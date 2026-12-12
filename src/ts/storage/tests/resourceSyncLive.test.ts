import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { createFakeLockManager } from "./fakeLockManager";
import { tick } from "svelte";
import { get } from "svelte/store";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { secretPathKey } from "../../../../shared/llmSecrets.ts";
import { type ResourceChangesSince, type ResourceRevisionListing } from "../../../../shared/resources.ts";
import { recoverOldDelete, warmMutationGraph } from "./mutationStoresHarness";
import { type ServerFeedEvent, StoreBackedServer } from "./storeBackedServer";

// Live updates over the real server store and its real change feed: every commit "another tab" (or
// a server job) makes is published by the store and handed to the client's `noteRemoteChanges` the
// way `network/eventFeed.ts` hands it a `change` frame of the loaded epoch (synchronously by
// default, right after the commit, so an echo of this tab's own save arrives before its
// acknowledgement; paused where a test needs a delay). The save adapter, the chat module, and the
// selection module run for real; the socket is in `network/eventFeed.test.ts`. Every case checks
// that a remote change becomes neither an outgoing write nor a discard: a local edit is lost only
// through a 409 with its notice.

const { server, alerts, dispatch } = vi.hoisted(() => ({
    server: { current: null as any },
    alerts: {
        error: vi.fn(),
        normal: vi.fn(),
        normalWait: vi.fn(async () => undefined),
        terminal: vi.fn(async () => undefined),
    },
    /** When set, a request waits here after authentication and before `beforeDispatch`. */
    dispatch: { gate: null as Promise<void> | null },
}));

vi.mock("../serverAuth", () => ({
    // `authFetch`'s contract: `beforeDispatch` runs after authentication and signing, right before the request.
    authFetch: async (path: string, init?: RequestInit, options: { beforeDispatch?: () => void } = {}) => {
        if (dispatch.gate) {
            await dispatch.gate;
        }
        options.beforeDispatch?.();
        return server.current.fetch(path, init);
    },
    getNodeServerProxyAuth: async () => "signed-token",
}));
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
vi.mock("../../process/modules", () => ({
    moduleUpdate: vi.fn(),
    getModules: vi.fn(() => []),
    getModuleLorebooks: vi.fn(() => []),
    getModuleAssets: vi.fn(() => []),
}));
vi.mock("../../parser/parser.svelte", () => ({ risuChatParser: vi.fn((text: string) => text) }));
vi.mock("../../globalApi.svelte", async () => (await import("../../tests/globalApiMock")).createGlobalApiMock());

type Sync = typeof import("../resourceSync.svelte");
type Client = typeof import("../resourceClient");
type ChatModule = typeof import("../chatStore.svelte");
type Bootstrap = typeof import("../../bootstrap");
type SettingsViews = typeof import("../settingsViews.svelte");
type CharacterStore = typeof import("../characterStore.svelte");
type Selection = typeof import("../selection.svelte");
type Secrets = typeof import("../llmSecrets.svelte");

const originalLocation = Object.getOwnPropertyDescriptor(globalThis, "location");
const m = (id: string, data: string, role: "user" | "char" = "user") => ({ role, data, chatId: id }) as any;
const chat = (id: string, messages: any[] = []) =>
    ({ id, name: id, note: "", localLore: [], message: messages }) as any;
const create = (characterId: string, id: string, messages: any[] = []) => ({
    characterId,
    chatId: id,
    baseRevision: null,
    ops: [{ op: "create", chat: chat(id, messages) }],
});
const refK = { chaId: "c", chatId: "k" };
const STORED_KEY = "sk-first-credential-1234";

/**
 * Boots the adapter and the chat module the way `loadData` does, against a store-backed server
 * with the change feed: presets `pa` and `pb`, character `c` (chats `k` with messages a, b, c and
 * `j`, empty) and character `d` (chat `m`), `c` selected. Then live delivery starts. `prepare`
 * edits the server after the fixture records and before the boot read.
 */
async function boot(options: { secret?: boolean; prepare?: (fake: StoreBackedServer) => void } = {}) {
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
    if (options.secret) {
        fake.set("llmSecrets", "main", { ...fake.record("llmSecrets", "main")!.data, openAIKey: STORED_KEY });
    }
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
    const secrets: Secrets = await import("../llmSecrets.svelte");

    const snapshot = await fake.readAllWithChats();
    sync.seedResources(snapshot);
    chatModule.seedChats(snapshot.chats ?? [], snapshot.chatOrders ?? []);
    bootstrap.installBootRecords(snapshot);
    selection.selectCharacter("c");
    chatModule.initializeChats();
    const adding = vi.spyOn(window, "addEventListener").mockImplementation(() => {});
    const addingDocument = vi.spyOn(document, "addEventListener").mockImplementation(() => {});
    sync.startResourceSync();
    adding.mockRestore();
    addingDocument.mockRestore();
    await tick();
    await sync.flushResources();
    expect(fake.batchCount()).toBe(0);
    fake.requests.length = 0;
    fake.feedEvents.length = 0;

    // The live-update socket's stand-in: each `change` of the loaded epoch goes to `noteRemoteChanges`.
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

    // Holds the next request matching `hold` after the server answered it (the answer is a snapshot
    // of that moment); `afterApply` runs right after a request was applied, before its answer returns.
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

    /** The character wrappers, with the chat module's compatibility view (`chats`, `chatPage`). */
    const characters = () => characterList() as any[];
    const character = (id = "c") => characters().find((entry: any) => entry.chaId === id);
    // The membership: a chat another writer created is listed as a summary until it is loaded, so the
    // compatibility view (the loaded chats only) is not the list.
    const chatIds = (id = "c") => chatModule.chatList(id).map((entry) => entry.id);
    // The chat module's own read of a loaded chat: the wrapper's `chats` builds a fresh list on every
    // read, which a check over a thousand chats would rebuild once per chat. A case reading a chat that
    // arrived as a summary loads it first (`ensureChatLoaded`).
    const texts = (chaId: string, chatId: string) =>
        chatModule.findChat({ chaId, chatId })!.message.map((message: any) => message.data);
    return {
        fake,
        sync,
        client,
        chat: chatModule,
        selection,
        secrets,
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

beforeAll(() => warmMutationGraph(), 60_000);

beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    dispatch.gate = null;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.stubGlobal("location", { reload: vi.fn(), protocol: "http:", host: "test" });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.clearAllMocks();
    if (originalLocation) Object.defineProperty(globalThis, "location", originalLocation);
    else Reflect.deleteProperty(globalThis, "location");
    server.current?.close();
});

const reads = (fake: StoreBackedServer) => fake.requests.filter((r) => r.path === "/api/resources/read").length;
const characterKind = (fake: StoreBackedServer) => fake.kind("characters");
/** Another tab edits the `ui` section. */
const editUi = (fake: StoreBackedServer, patch: Record<string, unknown>) =>
    fake.set("ui", "main", { ...fake.record("ui", "main")!.data, ...patch });
/** Advances past the cycle's delay and lets it finish; then asserts that nothing else follows. */
async function settle(fake: StoreBackedServer) {
    await vi.advanceTimersByTimeAsync(1500);
    const before = { reads: reads(fake), batches: fake.batchCount(), all: fake.requests.length };
    await vi.advanceTimersByTimeAsync(5000);
    expect({ reads: reads(fake), batches: fake.batchCount(), all: fake.requests.length }).toEqual(before);
}

describe("remote UI language replacements", () => {
    async function languageBoot() {
        const h = await boot({ prepare: (fake) => editUi(fake, { language: "en" }) });
        const locale = await vi.importActual<typeof import("src/lang")>("src/lang");
        const change = vi.mocked((await import("src/lang")).changeLanguage);
        change.mockImplementation(locale.changeLanguage);
        await locale.changeLanguage("en");
        (await import("../../bootstrap")).watchRemoteRecords();
        const finishRemoteKoreanLoad = async () => {
            expect(change).toHaveBeenLastCalledWith("ko");
            await change.mock.results.at(-1)!.value;
        };
        return { ...h, locale, change, finishRemoteKoreanLoad };
    }

    it("applies a live UI language, ignores other records, and reapplies the same remote language after a local switch", async () => {
        const h = await languageBoot();
        try {
            editUi(h.fake, { language: "ko" });
            await settle(h.fake);
            await h.finishRemoteKoreanLoad();
            expect(h.settings.ui.language).toBe("ko");
            expect(h.locale.language.settings).toBe("설정");

            h.settings.ui.language = "es";
            await h.locale.changeLanguage("es");
            await h.sync.flushResources();
            expect(h.locale.language.settings).toBe("Configuración");
            h.change.mockClear();
            h.fake.set("providers", "main", {
                ...h.fake.record("providers", "main")!.data,
                presetChain: "remote chain",
            });
            await settle(h.fake);
            expect(h.change).not.toHaveBeenCalled();
            expect(h.locale.language.settings).toBe("Configuración");

            editUi(h.fake, { language: "ko" });
            await settle(h.fake);
            await h.finishRemoteKoreanLoad();
            expect(h.settings.ui.language).toBe("ko");
            expect(h.locale.language.settings).toBe("설정");
        } finally {
            await h.locale.changeLanguage("en");
            h.change.mockReset();
        }
    });

    it("applies the server language when a same-field UI conflict replaces a local language edit", async () => {
        const h = await languageBoot();
        try {
            h.settings.ui.language = "es";
            await h.locale.changeLanguage("es");
            editUi(h.fake, { language: "ko" });
            expect((await h.sync.flushResources()).discarded).toContain("ui/main");
            await h.finishRemoteKoreanLoad();
            expect(h.settings.ui.language).toBe("ko");
            expect(h.locale.language.settings).toBe("설정");
        } finally {
            await h.locale.changeLanguage("en");
            h.change.mockReset();
        }
    });
});
const noNotice = () => {
    expect(alerts.normal).not.toHaveBeenCalled();
    expect(alerts.error).not.toHaveBeenCalled();
};

describe("display settings synchronized between tabs", () => {
    const scheme = (type: "dark" | "light", bgcolor: string) => ({
        type,
        bgcolor,
        darkbg: "#000001",
        borderc: "#000002",
        selected: "#000003",
        draculared: "#000004",
        textcolor: "#000005",
        textcolor2: "#000006",
        darkBorderc: "#000007",
        darkbutton: "#000008",
    });
    const textTheme = (standard: string) => ({
        FontColorStandard: standard,
        FontColorItalic: "#100001",
        FontColorBold: "#100002",
        FontColorItalicBold: "#100003",
        FontColorQuote1: "#100004",
        FontColorQuote2: "#100005",
    });
    const displaySettings = {
        colorSchemeName: "custom",
        colorScheme: scheme("light", "#eeeeee"),
        textTheme: "custom",
        customTextTheme: textTheme("#123456"),
        font: "custom",
        customFont: "Remote Font",
        customCSS: ".chattext { letter-spacing: 2px; }",
        animationSpeed: 0.7,
        heightMode: "dvh",
        textAreaSize: 2,
        sideBarSize: 3,
        textAreaTextSize: 1,
    };
    const css = (name: string) => document.documentElement.style.getPropertyValue(name);

    async function bootWithDisplay() {
        document.documentElement.removeAttribute("style");
        const booted = await boot();
        const bootstrap: Bootstrap = await import("../../bootstrap");
        const colors = await import("../../gui/colorscheme");
        const sizes = await import("../../gui/guisize");
        const { updateAnimationSpeed } = await import("../../gui/animation");
        const { CustomCSSStore } = await import("../../stores.svelte");
        bootstrap.watchRemoteRecords();
        const applyDisplay = () => {
            colors.updateColorScheme();
            colors.updateTextThemeAndCSS();
            updateAnimationSpeed();
            sizes.updateGuisize();
        };
        // The initial page paint, as at boot; remote delivery must update this page on its own.
        applyDisplay();
        return { ...booted, colors, sizes, CustomCSSStore, applyDisplay };
    }

    function expectDisplay({ colors, sizes, CustomCSSStore }: Awaited<ReturnType<typeof bootWithDisplay>>) {
        for (const [name, value] of Object.entries(displaySettings.colorScheme)) {
            if (name !== "type") {
                const property = `--risu-theme-${name.toLowerCase()}`;
                expect(css(property), property).toBe(value);
            }
        }
        expect(document.documentElement.style.colorScheme).toBe("light");
        expect(get(colors.ColorSchemeTypeStore)).toBe("light");
        for (const [name, value] of Object.entries(displaySettings.customTextTheme)) {
            expect(css(`--${name}`), name).toBe(value);
        }
        expect(css("--risu-font-family")).toBe("Remote Font");
        expect(get(CustomCSSStore)).toBe(".chattext { letter-spacing: 2px; }");
        expect(css("--risu-animation-speed")).toBe("0.7s");
        expect(css("--risu-height-size")).toBe("100dvh");
        expect(css("--sidebar-size")).toBe("36rem");
        expect(get(sizes.textAreaSize)).toBe(2);
        expect(get(sizes.sideBarSize)).toBe(3);
        expect(get(sizes.textAreaTextSize)).toBe(1);
    }

    afterEach(() => document.documentElement.removeAttribute("style"));

    it("repaints the page when another writer replaces the ui record", async () => {
        const page = await bootWithDisplay();
        const { fake, settings } = page;
        expect(document.documentElement.style.colorScheme).toBe("dark");
        expect(css("--risu-theme-bgcolor")).not.toBe(displaySettings.colorScheme.bgcolor);
        const current = fake.record("ui", "main")!;
        fake.store.applyChanges({
            ops: [
                {
                    kind: fake.kind("ui"),
                    id: "main",
                    baseRevision: current.revision,
                    data: { ...current.data, ...displaySettings },
                },
            ],
        });
        await settle(fake);

        expect(settings.ui).toMatchObject(displaySettings);
        expectDisplay(page);
        expect(fake.batchCount()).toBe(0);
        expect(location.reload).not.toHaveBeenCalled();
    });

    it("does not repaint the page when its own ui save is echoed back", async () => {
        const page = await bootWithDisplay();
        const { fake, sync, client, settings, live, flushFeed } = page;
        live.paused = true;
        Object.assign(settings.ui, displaySettings);
        page.applyDisplay();
        expectDisplay(page);
        // Observe only writes after the local settings action has painted the page.
        const writes = vi.spyOn(document.documentElement.style, "setProperty");
        await sync.flushResources();
        expect(fake.batchCount()).toBe(1);
        expect(fake.record("ui", "main")!.data).toMatchObject(displaySettings);
        expect(live.queue).toEqual([
            expect.objectContaining({
                type: "change",
                epoch: client.getResourceEpoch(),
                changes: expect.objectContaining({
                    resources: [
                        expect.objectContaining({
                            kind: "ui",
                            id: "main",
                            revision: fake.record("ui", "main")!.revision,
                        }),
                    ],
                }),
            }),
        ]);
        // Deliver the actual server echo after acknowledgement and drain the adapter's timers.
        live.paused = false;
        flushFeed();
        expect(live.queue).toEqual([]);
        await settle(fake);

        expect(writes).not.toHaveBeenCalled();
        expectDisplay(page);
    });
});

describe("records another writer committed", () => {
    it("applies an idle record's change without a write, a notice, or a discard entry", async () => {
        const { fake, sync, settings } = await boot();
        editUi(fake, { zoomsize: 150 });
        await settle(fake);
        expect(settings.ui.zoomsize).toBe(150);
        expect(sync.heldRecordRevision("ui", "main")).toBe(fake.record("ui", "main")!.revision);
        expect(reads(fake)).toBe(1);
        expect(fake.batchCount()).toBe(0);
        noNotice();
        expect(await sync.flushResources()).toEqual({ discarded: [], refused: [] });
    });

    it("applies another writer's character update raw, without a write; the element and a retained nested wrapper then write into the applied copy on its revision", async () => {
        const { fake, sync, characters, character } = await boot();
        // `d` is not selected (`c` is): its record's own writes are saved all the same.
        expect(characters()[0].chaId).toBe("c");
        character("d").globalLore = [{ key: "k", content: "mine" }];
        await tick();
        await sync.flushResources();
        expect(fake.record("characters", "d")!.data.globalLore).toEqual([{ key: "k", content: "mine" }]);
        await settle(fake);
        const element = character("d");
        const entry = element.globalLore[0];
        const chats = element.chats;
        const batches = fake.batchCount();
        fake.set("characters", "d", {
            ...fake.record("characters", "d")!.data,
            name: "D remote",
            globalLore: [{ key: "k", content: "remote" }],
        });
        await settle(fake);
        expect(element.name).toBe("D remote");
        expect(entry.content).toBe("remote");
        // `chats` is a fresh array on every read; the chats are the same ones.
        expect(element.chats).toEqual(chats);
        element.chats.forEach((entry: unknown, index: number) => expect(entry).toBe(chats[index]));
        expect(fake.batchCount()).toBe(batches);
        noNotice();
        const held = fake.record("characters", "d")!.revision;
        expect(sync.heldRecordRevision("characters", "d")).toBe(held);
        entry.content = "edited after the update";
        await tick();
        await sync.flushResources();
        const last = fake.batchBodies().at(-1) as any;
        expect(last.ops).toEqual([expect.objectContaining({ kind: "characters", id: "d", baseRevision: held })]);
        expect(fake.record("characters", "d")!.data).toMatchObject({
            name: "D remote",
            globalLore: [{ key: "k", content: "edited after the update" }],
        });
        noNotice();
    });

    it("drops the echo of this tab's own save that arrives before its acknowledgement, and keeps the acknowledged revision", async () => {
        const { fake, sync, settings } = await boot();
        settings.ui.zoomsize = 120;
        await tick();
        await sync.flushResources();
        // The feed delivered the commit inside the batch request, before its answer.
        expect(fake.feedEvents).toHaveLength(1);
        expect(sync.heldRecordRevision("ui", "main")).toBe(fake.record("ui", "main")!.revision);
        await settle(fake);
        expect(reads(fake)).toBe(0);
        expect(fake.batchCount()).toBe(1);
        expect(settings.ui.zoomsize).toBe(120);
        noNotice();
    });

    it("does not apply a copy read while this tab edited the record; its save then conflicts through the 409 path and merges the other tab's field with no notice", async () => {
        vi.stubGlobal("indexedDB", new IDBFactory());
        vi.stubGlobal("IDBKeyRange", IDBKeyRange);
        vi.spyOn(navigator, "locks", "get").mockReturnValue(createFakeLockManager());
        const { fake, settings, intercept, sync } = await boot();
        const journal = (await import("../draftJournal")).pageDraftJournal();
        expect(await journal.start()).toBe(true);
        const base = fake.record("ui", "main")!;
        try {
            intercept.hold = (path) => path === "/api/resources/read";
            editUi(fake, { zoomsize: 200 });
            const theirs = fake.record("ui", "main")!.revision;
            await vi.advanceTimersByTimeAsync(100);
            expect(intercept.release).not.toBeNull();
            // The local edit lands while the read is out.
            settings.ui.iconsize = 77;
            intercept.release!();
            await vi.advanceTimersByTimeAsync(0);
            // The fetched copy was not applied over the edit: the edit was still in the mirror when the batch left.
            const batch = fake.batchBodies()[0];
            expect(batch?.ops).toEqual([
                { kind: "ui", id: "main", baseRevision: base.revision, patch: { set: { iconsize: 77 }, remove: [] } },
            ]);
            await vi.advanceTimersByTimeAsync(3000);
            // Two tabs edited different fields of one section: both are kept, the merged write goes on the
            // server's revision, with no notice and no recovery draft.
            noNotice();
            expect(settings.ui.zoomsize).toBe(200);
            expect(settings.ui.iconsize).toBe(77);
            expect(fake.record("ui", "main")!.data).toMatchObject({ zoomsize: 200, iconsize: 77 });
            expect(fake.batchBodies().map((body) => body.ops)).toEqual([
                batch!.ops,
                [{ kind: "ui", id: "main", baseRevision: theirs, patch: { set: { iconsize: 77 }, remove: [] } }],
            ]);
            await settle(fake);
            await sync.flushResources();
            await vi.advanceTimersByTimeAsync(500);
            expect(fake.batchCount()).toBe(2);
            expect(await journal.listDrafts()).toEqual([]);
            expect((await journal.readOwn()).filter((row) => row.target === "ui\0main")).toEqual([]);
        } finally {
            sync.stopResourceSync();
            await journal.close();
        }
    });

    it("keeps a recovery draft after a held copy read meets different edits of the same ui field", async () => {
        vi.stubGlobal("indexedDB", new IDBFactory());
        vi.stubGlobal("IDBKeyRange", IDBKeyRange);
        vi.spyOn(navigator, "locks", "get").mockReturnValue(createFakeLockManager());
        const { fake, settings, intercept, sync } = await boot();
        const journal = (await import("../draftJournal")).pageDraftJournal();
        expect(await journal.start()).toBe(true);
        const base = fake.record("ui", "main")!;
        const text = JSON.stringify({ ...base.data, iconsize: 77 });
        try {
            intercept.hold = (path) => path === "/api/resources/read";
            editUi(fake, { iconsize: 200 });
            await vi.advanceTimersByTimeAsync(100);
            expect(intercept.release).not.toBeNull();
            // The local edit lands while the read is out.
            settings.ui.iconsize = 77;
            intercept.release!();
            await vi.advanceTimersByTimeAsync(0);
            // The fetched copy was not applied over the edit: the edit was still in the mirror when the batch left.
            const batch = fake.batchBodies()[0];
            expect(batch?.ops).toEqual([
                { kind: "ui", id: "main", baseRevision: base.revision, patch: { set: { iconsize: 77 }, remove: [] } },
            ]);
            await vi.advanceTimersByTimeAsync(3000);
            // Both tabs changed the same field: the server wins and the sent local text is recoverable.
            expect(alerts.normal).toHaveBeenCalledWith("reloaded");
            expect(settings.ui.iconsize).toBe(200);
            expect(fake.record("ui", "main")!.data.iconsize).toBe(200);
            expect(fake.batchCount()).toBe(1);
            const drafts = await journal.listDrafts();
            expect(drafts).toHaveLength(1);
            expect(drafts[0]).toMatchObject({
                id: expect.any(String),
                epoch: fake.store.epoch(),
                scope: "record",
                target: "ui\0main",
            });
            expect(
                Object.fromEntries(Object.entries(drafts[0].layers).map(([name, layer]) => [name, layer.value])),
            ).toEqual({
                sent: { op: "update", baseRevision: base.revision, text, dispatched: true, inDoubt: false },
            });
            await settle(fake);
            await sync.flushResources();
            await vi.advanceTimersByTimeAsync(500);
            expect(await journal.listDrafts()).toEqual(drafts);
            expect((await journal.readOwn()).filter((row) => row.target === "ui\0main")).toEqual([]);
        } finally {
            sync.stopResourceSync();
            await journal.close();
        }
    });

    it("leaves a record alone while its save is in flight and applies a later commit after the acknowledgement", async () => {
        const { fake, settings, intercept } = await boot();
        intercept.afterApply = (path) => {
            expect(path).toBe("/api/resources/batch");
            // Another tab commits right after this tab's save, before its answer arrives.
            editUi(fake, { iconsize: 55 });
        };
        settings.ui.zoomsize = 111;
        await settle(fake);
        expect(settings.ui.zoomsize).toBe(111);
        expect(settings.ui.iconsize).toBe(55);
        expect(fake.record("ui", "main")!.data).toMatchObject({ zoomsize: 111, iconsize: 55 });
        expect(fake.batchCount()).toBe(1);
        expect(reads(fake)).toBe(1);
        noNotice();
    });

    it("does not apply a read answer older than a job's hydration that landed meanwhile", async () => {
        const { fake, sync, settings, intercept } = await boot();
        intercept.hold = (path) => path === "/api/resources/read";
        editUi(fake, { zoomsize: 201 });
        await vi.advanceTimersByTimeAsync(100);
        expect(intercept.release).not.toBeNull();
        editUi(fake, { zoomsize: 202 });
        const newest = fake.record("ui", "main")!;
        expect(sync.applyHydration({ kind: "ui", id: "main", revision: newest.revision, data: newest.data })).toBe(
            true,
        );
        intercept.release!();
        await settle(fake);
        expect(settings.ui.zoomsize).toBe(202);
        expect(sync.heldRecordRevision("ui", "main")).toBe(newest.revision);
        expect(fake.batchCount()).toBe(0);
        noNotice();
    });

    it("resolves this tab's model preset selection after a modelPresets replacement removed the selected one, without a write, leaving the prompt selection", async () => {
        const { fake, settings, selection } = await boot();
        selection.selectPreset("pb");
        selection.selectModelPreset("mb");
        fake.set("modelPresets", "main", [fake.record("modelPresets", "main")!.data[0]]);
        await settle(fake);
        expect(settings.modelPresets.map((preset: any) => preset.id)).toEqual(["ma"]);
        expect(selection.selection.modelPresetId).toBe("ma");
        expect(selection.selection.presetId).toBe("pb");
        expect(settings.presets.map((preset: any) => preset.id)).toEqual(["pa", "pb"]);
        expect(fake.batchCount()).toBe(0);
        noNotice();
    });

    it("resolves this tab's preset selection after a presets replacement removed the selected one, without a write", async () => {
        const { fake, settings, selection } = await boot();
        const ids = (fake.record("presets", "main")!.data as { id: string }[]).map((preset) => preset.id);
        selection.selectPreset(ids[1]);
        fake.set("presets", "main", [fake.record("presets", "main")!.data[0]]);
        await settle(fake);
        expect(settings.presets.map((preset: any) => preset.id)).toEqual([ids[0]]);
        expect(selection.selection.presetId).toBe(ids[0]);
        expect(fake.batchCount()).toBe(0);
        noNotice();
    });

    it("brings an `authRefreshes` entry a server job wrote to this tab (the job socket never carries that kind)", async () => {
        const { fake, sync, settings } = await boot();
        fake.lock!.addToken("T");
        const kind = fake.kind("authRefreshes");
        const entries = [{ url: "https://mcp.test", refreshToken: "refresh-1" }];
        fake.store.applyChanges(
            {
                ops: [
                    { kind, id: "main", baseRevision: fake.record("authRefreshes", "main")!.revision, data: entries },
                ],
            },
            { epoch: fake.store.epoch(), jobToken: "T" },
        );
        const stored = fake.record("authRefreshes", "main")!;
        expect(
            sync.applyHydration({ kind: "authRefreshes", id: "main", revision: stored.revision, data: stored.data }),
        ).toBe(false);
        await settle(fake);
        expect(settings.authRefreshes).toEqual(entries);
        expect(fake.batchCount()).toBe(0);
        noNotice();
    });

    it("adopts another credential with the same hint: the masked status is the same, every credential cache is invalidated, nothing is written", async () => {
        const { fake, settings, secrets } = await boot({ secret: true });
        const path = secretPathKey({ kind: "flat", field: "openAIKey" });
        expect(secrets.llmSecretState.masked?.openAIKey).toEqual({ set: true, hint: "1234" });
        const before = secrets.llmSecretState.versions[path] ?? 0;
        fake.set("llmSecrets", "main", {
            ...fake.record("llmSecrets", "main")!.data,
            openAIKey: "sk-other-credential-xx1234",
        });
        await settle(fake);
        expect(secrets.llmSecretState.masked?.openAIKey).toEqual({ set: true, hint: "1234" });
        expect(secrets.llmSecretState.versions[path]).toBe(before + 1);
        expect(settings.llmSecrets.openAIKey).toBe("");
        expect(JSON.stringify(fake.feedEvents)).not.toContain("credential");
        expect(fake.batchCount()).toBe(0);
        expect(fake.secretRequests()).toEqual([]);
        noNotice();
    });
});

describe("chats and chat lists another writer changed", () => {
    it("applies another tab's by-id message edit of an idle chat as the feed's patch, with no read", async () => {
        const { fake, chat, texts } = await boot();
        fake.chatBatch([
            {
                characterId: "c",
                chatId: "k",
                baseRevision: fake.chat("c", "k")!.revision,
                ops: [{ op: "setText", id: "b", text: "B2" } as any],
            },
        ]);
        const entry = (fake.feedEvents.at(-1) as Extract<ServerFeedEvent, { type: "change" }>).changes.chats[0];
        expect(entry.patch).toMatchObject({ messages: [{ after: "a", message: { chatId: "b", data: "B2" } }] });
        // Applied as the feed delivered it, before any cycle runs.
        expect(texts("c", "k")).toEqual(["A", "B2", "C"]);
        await settle(fake);
        expect(texts("c", "k")).toEqual(["A", "B2", "C"]);
        expect(chat.heldChatRevision(refK)).toBe(fake.chat("c", "k")!.revision);
        expect(reads(fake)).toBe(0);
        expect(fake.batchCount()).toBe(0);
        noNotice();
    });

    it("refreshes an idle chat whole on another tab's whole-chat write (`replace`, no patch)", async () => {
        const { fake, texts } = await boot();
        const replaced = JSON.parse(JSON.stringify(fake.chat("c", "k")!.data));
        replaced.message[1].data = "B3";
        fake.chatBatch([
            {
                characterId: "c",
                chatId: "k",
                baseRevision: fake.chat("c", "k")!.revision,
                ops: [{ op: "replace", chat: replaced } as any],
            },
        ]);
        const entry = (fake.feedEvents.at(-1) as Extract<ServerFeedEvent, { type: "change" }>).changes.chats[0];
        expect(entry).not.toHaveProperty("patch");
        await settle(fake);
        expect(texts("c", "k")).toEqual(["A", "B3", "C"]);
        expect(reads(fake)).toBe(1);
        expect(fake.batchCount()).toBe(0);
        noNotice();
    });

    it("applies another writer's reorder after this tab's own reorder settles", async () => {
        const { fake, chat, chatIds, intercept } = await boot();
        intercept.afterApply = () => {
            fake.store.applyChanges({
                chatOrders: [{ characterId: "c", baseRevision: fake.order("c")!.revision, ids: ["k", "j"] }],
            });
        };
        chat.reorderChats("c", ["j", "k"]);
        await settle(fake);
        expect(fake.order("c")!.ids).toEqual(["k", "j"]);
        expect(chatIds()).toEqual(["k", "j"]);
        expect(fake.batchCount()).toBe(1);
        noNotice();
    });

    it("reads a chat list again when a reorder is announced while the list's read was out", async () => {
        const { fake, chatIds, intercept } = await boot();
        intercept.hold = (path) => path === "/api/resources/read";
        fake.store.applyChanges({ chats: [create("c", "y")] });
        await vi.advanceTimersByTimeAsync(100);
        expect(intercept.release).not.toBeNull();
        fake.store.applyChanges({
            chatOrders: [{ characterId: "c", baseRevision: fake.order("c")!.revision, ids: ["y", "k", "j"] }],
        });
        intercept.release!();
        await settle(fake);
        expect(chatIds()).toEqual(["y", "k", "j"]);
        expect(fake.batchCount()).toBe(0);
    });

    it("keeps a chat whose delete an earlier build journaled out of the mirror while the delete is queued, and takes it back when the server refuses the delete", async () => {
        const { fake, chat, chatIds, intercept } = await boot();
        const seen: string[][] = [];
        intercept.beforeRequest = (path) => {
            if (path === "/api/resources/batch") {
                seen.push(chatIds());
            }
        };
        // Both before the cycle: the list is read and applied while the delete is still queued.
        recoverOldDelete(chat, { chaId: "c", chatId: "j" });
        fake.store.applyChanges({ chats: [create("c", "y")] });
        await settle(fake);
        expect(seen[0]).not.toContain("j");
        expect(fake.batchBodies()[0].chats).toEqual([
            expect.objectContaining({ chatId: "j", ops: [{ op: "delete" }] }),
        ]);
        // The server refuses a delete op (the trash route deletes chats): the chat stays and comes back.
        expect(fake.chat("c", "j")).not.toBeNull();
        expect(chatIds()).toEqual(["k", "j", "y"]);
        expect(fake.order("c")!.ids).toEqual(["k", "j", "y"]);
        // The refusal takes the ordinary conflict path: one reload notice.
        expect(alerts.normal).toHaveBeenCalledExactlyOnceWith("reloaded");
        expect(alerts.error).not.toHaveBeenCalled();
    });

    it("never writes when another writer replaces a character's only chat: the new chat joins the list, then the old one leaves it", async () => {
        const { fake, chatIds } = await boot();
        // A chat is deleted for good only while the character has another chat outside the trash.
        fake.store.applyChanges({ chats: [create("d", "n")] });
        await settle(fake);
        expect(chatIds("d")).toEqual(["m", "n"]);
        expect(fake.batchCount()).toBe(0);
        fake.deleteChatForever("d", "m");
        await settle(fake);
        expect(chatIds("d")).toEqual(["n"]);
        expect(fake.batchCount()).toBe(0);
        noNotice();
    });

    it("does not let a delayed chat-list answer remove a newer copy a job installed meanwhile", async () => {
        const { fake, sync, live, flushFeed, chatIds, texts, intercept } = await boot();
        intercept.hold = (path) => path === "/api/resources/read";
        fake.deleteChatForever("c", "j");
        await vi.advanceTimersByTimeAsync(600);
        expect(intercept.release).not.toBeNull();
        // While the read (its answer: deleted) is out, the chat is created again and a job's event installs it.
        live.paused = true;
        fake.store.applyChanges({ chats: [create("c", "j", [m("r", "again", "char")])] });
        const recreated = fake.chat("c", "j")!;
        expect(
            sync.applyHydration({
                kind: "chats",
                characterId: "c",
                id: "j",
                revision: recreated.revision,
                data: recreated.data,
            }),
        ).toBe(true);
        intercept.release!();
        // Right after the answer (before any later cycle could read the list again): the copy stays.
        await vi.advanceTimersByTimeAsync(0);
        expect(chatIds()).toContain("j");
        expect(texts("c", "j")).toEqual(["again"]);
        await vi.advanceTimersByTimeAsync(1000);
        expect(chatIds()).toContain("j");
        flushFeed();
        live.paused = false;
        await settle(fake);
        expect(chatIds()).toContain("j");
        expect(texts("c", "j")).toEqual(["again"]);
        expect(fake.batchCount()).toBe(0);
    });

    it("does not let a delayed idle read's deletion answer remove a newer copy a job installed meanwhile", async () => {
        const { fake, sync, live, chatIds, texts, intercept } = await boot();
        live.paused = true;
        fake.deleteChatForever("c", "j");
        // Only the chat's ref arrives (its order's ref is later): the chat's idle read is the one held.
        intercept.hold = (path) => path === "/api/resources/read";
        sync.noteRemoteChanges({
            resources: [],
            chats: [{ characterId: "c", id: "j", revision: null }],
            chatOrders: [],
        });
        await vi.advanceTimersByTimeAsync(600);
        expect(intercept.release).not.toBeNull();
        expect(fake.requests.filter((r) => r.path === "/api/resources/read").at(-1)!.body.chats).toEqual([
            { characterId: "c", id: "j" },
        ]);
        fake.store.applyChanges({ chats: [create("c", "j", [m("r", "again", "char")])] });
        const recreated = fake.chat("c", "j")!;
        expect(
            sync.applyHydration({
                kind: "chats",
                characterId: "c",
                id: "j",
                revision: recreated.revision,
                data: recreated.data,
            }),
        ).toBe(true);
        intercept.release!();
        await vi.advanceTimersByTimeAsync(0);
        expect(chatIds()).toContain("j");
        expect(texts("c", "j")).toEqual(["again"]);
        live.paused = false;
        live.queue.length = 0;
        await settle(fake);
        expect(texts("c", "j")).toEqual(["again"]);
        expect(fake.batchCount()).toBe(0);
    });

    it("applies a job's chat once whichever comes first, the job event or the feed, and keeps the job's metadata at the same revision", async () => {
        for (const order of ["job first", "feed first"] as const) {
            const { fake, sync, chat, live, flushFeed, texts } = await boot();
            live.paused = true;
            fake.chatBatch([
                {
                    characterId: "c",
                    chatId: "k",
                    baseRevision: fake.chat("c", "k")!.revision,
                    ops: [{ op: "setText", id: "b", text: "B1" } as any],
                },
            ]);
            const committed = fake.chat("c", "k")!;
            const event = {
                kind: "chats",
                characterId: "c",
                id: "k",
                revision: committed.revision,
                data: committed.data,
                job: { jobId: "J", streaming: [{ messageId: "b", generationId: "g1", seq: 0 }] },
            };
            if (order === "job first") {
                sync.applyHydration(event);
                flushFeed();
                await vi.advanceTimersByTimeAsync(1500);
                expect(reads(fake), order).toBe(0);
            } else {
                // The feed's by-id patch applies at once with no read; the job's copy at the same
                // revision still takes the job's lock.
                flushFeed();
                expect(texts("c", "k"), order).toEqual(["A", "B1", "C"]);
                await vi.advanceTimersByTimeAsync(1500);
                expect(reads(fake), order).toBe(0);
                sync.applyHydration(event);
            }
            expect(texts("c", "k"), order).toEqual(["A", "B1", "C"]);
            expect(chat.isMessageLocked(refK, "b"), order).toBe(true);
            expect(fake.batchCount(), order).toBe(0);
            server.current.close();
        }
    });
});

describe("work that waits", () => {
    it("applies a generating character's update at once, without a write (the generation deferral is gone)", async () => {
        const { fake, sync, chat, character } = await boot();
        // A server job of this tab streams into `d`'s chat: `d` is generating. Nothing holds a
        // generating character's record back; the job keeps its chat locked.
        chat.applyServerGeneration(
            { chaId: "d", chatId: "m" },
            { jobId: "J", messageId: "x", generationId: "g1", text: "X", seq: 0 },
        );
        expect(chat.isCharacterGenerating("d")).toBe(true);
        try {
            fake.set("characters", "d", { chaId: "d", name: "D remote" });
            await settle(fake);
            expect(reads(fake)).toBe(1);
            expect(character("d").name).toBe("D remote");
            expect(sync.heldRecordRevision("characters", "d")).toBe(fake.record("characters", "d")!.revision);
            expect(fake.batchCount()).toBe(0);
            noNotice();
        } finally {
            chat.endServerJob("J");
        }
        // The generation's end changes nothing more.
        await settle(fake);
        expect(fake.batchCount()).toBe(0);
    });

    it("reads at most 1,000 announced chats per request and reaches every one", async () => {
        const ids = Array.from({ length: 1001 }, (_, index) => `n${index}`);
        const { fake, chat, live, flushFeed, chatIds, texts } = await boot({
            prepare: (fake) =>
                fake.store.applyChanges({
                    chats: ids.map((id) => create("d", id, [m(`${id}-m`, "old")])),
                }),
        });
        expect(chatIds("d")).toHaveLength(1002);
        // The announced chats are read whole only while they are loaded (an unloaded one is refreshed
        // through its character's summary list): loaded here, and pinned so the trim keeps them, as a
        // reader of a thousand chats would hold them.
        const release = chat.pinChats("d");
        await chat.loadChats("d");
        fake.requests.length = 0;
        live.paused = true;
        // Whole-chat writes (`replace`): a by-id write would apply as the feed's patch with no read.
        fake.store.applyChanges({
            chats: ids.map((id) => {
                const stored = fake.chat("d", id)!;
                const replaced = JSON.parse(JSON.stringify(stored.data));
                replaced.message[0].data = "new";
                return {
                    characterId: "d",
                    chatId: id,
                    baseRevision: stored.revision,
                    ops: [{ op: "replace" as const, chat: replaced }],
                };
            }),
        });
        flushFeed();
        live.paused = false;
        await settle(fake);
        const sizes = fake.requests
            .filter((r) => r.path === "/api/resources/read")
            .map((r) => (r.body.chats ?? []).length as number);
        expect(sizes.length).toBeGreaterThanOrEqual(2);
        expect(Math.max(...sizes)).toBeLessThanOrEqual(1000);
        expect(sizes.reduce((sum, size) => sum + size, 0)).toBe(1001);
        expect(ids.every((id) => texts("d", id)[0] === "new")).toBe(true);
        expect(fake.batchCount()).toBe(0);
        release();
    });
});

describe("the reconcile after a `hello`", () => {
    it("reads every record that differs, drops a removed one, and reads nothing when nothing differs", async () => {
        const { fake, sync, live, settings, character, chatIds, texts } = await boot();
        live.paused = true;
        editUi(fake, { zoomsize: 175 });
        fake.store.delete(characterKind(fake), "d", fake.record("characters", "d")!.revision);
        fake.store.applyChanges({ chats: [create("c", "z")] });
        fake.chatBatch([
            {
                characterId: "c",
                chatId: "k",
                baseRevision: fake.chat("c", "k")!.revision,
                ops: [{ op: "setText", id: "a", text: "A9" } as any],
            },
        ]);
        // The disconnected tab missed every event; its reconnect lists the revisions.
        live.queue.length = 0;
        live.paused = false;
        sync.reconcileRemote(fake.store.listRevisions());
        await settle(fake);
        expect(settings.ui.zoomsize).toBe(175);
        expect(character("d")).toBeUndefined();
        expect(chatIds()).toEqual(["k", "j", "z"]);
        expect(texts("c", "k")[0]).toBe("A9");
        expect(fake.batchCount()).toBe(0);
        noNotice();
        const before = reads(fake);
        sync.reconcileRemote(fake.store.listRevisions());
        await settle(fake);
        expect(reads(fake)).toBe(before);
    });
});

describe("halting for a restore", () => {
    it("leaves record and chat saves unacknowledged when a successful batch answers after the restore halt", async () => {
        const { fake, sync, client, settings, chat, intercept, live } = await boot();
        alerts.terminal.mockReturnValueOnce(new Promise(() => {}));
        live.paused = true;
        intercept.hold = (path) => path === "/api/resources/batch";
        settings.ui.iconsize = 44;
        chat.setMessageText(refK, "a", "sent before restore");
        const flushing = expect(sync.flushResources()).rejects.toThrow("Saving stopped: the server data was restored");
        await vi.advanceTimersByTimeAsync(0);
        expect(intercept.release).not.toBeNull();
        expect(fake.batchCount()).toBe(1);
        expect(fake.record("ui", "main")!.data.iconsize).toBe(44);
        expect(fake.texts("c", "k")[0]).toBe("sent before restore");

        client.epochMismatch("restored-epoch");
        expect(alerts.terminal).toHaveBeenCalledExactlyOnceWith("restored");
        const recordAtHalt = sync.heldRecordRevision("ui", "main");
        const chatAtHalt = chat.heldChatRevision(refK);
        expect(recordAtHalt).not.toBe(fake.record("ui", "main")!.revision);
        expect(chatAtHalt).not.toBe(fake.chat("c", "k")!.revision);
        expect(chat.chatHasUnackedWork(refK)).toBe(true);

        intercept.release!();
        await flushing;
        expect(location.reload).not.toHaveBeenCalled();
        expect(sync.heldRecordRevision("ui", "main")).toBe(recordAtHalt);
        expect(chat.heldChatRevision(refK)).toBe(chatAtHalt);
        expect(chat.chatHasUnackedWork(refK)).toBe(true);
    });

    it("applies nothing and sends nothing more once an epoch change lands during a live read", async () => {
        const { fake, client, settings, character, intercept } = await boot();
        intercept.hold = (path) => path === "/api/resources/read";
        editUi(fake, { zoomsize: 190 });
        // A local edit of another record does not wait for the live read: its batch goes first.
        character().name = "C local";
        await vi.advanceTimersByTimeAsync(100);
        expect(intercept.release).not.toBeNull();
        expect(fake.batchCount()).toBe(1);
        client.epochMismatch("restored-epoch");
        intercept.release!();
        await vi.advanceTimersByTimeAsync(5000);
        expect(fake.batchCount()).toBe(1);
        expect(settings.ui.zoomsize).not.toBe(190);
        expect(fake.record("characters", "c")!.data.name).toBe("C local");
        expect(alerts.terminal).toHaveBeenCalledWith("restored");
    });

    it("refuses a batch at dispatch when saving halted after it was captured", async () => {
        const { fake, sync, client, settings, chat } = await boot();
        let open!: () => void;
        dispatch.gate = new Promise<void>((resolve) => (open = resolve));
        settings.ui.iconsize = 44;
        chat.setMessageText(refK, "a", "local");
        const flushing = sync.flushResources().catch((error) => error);
        await vi.advanceTimersByTimeAsync(0);
        client.epochMismatch("restored-epoch");
        open();
        dispatch.gate = null;
        await flushing;
        await vi.advanceTimersByTimeAsync(5000);
        expect(fake.batchCount()).toBe(0);
        expect(fake.record("ui", "main")!.data.iconsize).not.toBe(44);
        expect(fake.texts("c", "k")[0]).toBe("A");
    });
});

describe("reconnecting through the revision log", () => {
    async function connectFeed(fake: StoreBackedServer) {
        const { FakeSocket } = await import("../../network/tests/eventSocket");
        const { revisionDigest } = await import("../../../../shared/resources.ts");
        // The server store's replay methods, typed structurally like `ServerStore` (no server import).
        const store = fake.store as unknown as {
            epoch(): string;
            cursor(): number;
            listChanges(since: number, until: number, epoch: string): ResourceChangesSince;
            listRevisions(): ResourceRevisionListing;
        };
        const feed = await import("../../network/eventFeed");
        FakeSocket.instances = [];
        vi.stubGlobal("WebSocket", FakeSocket);
        vi.spyOn(Math, "random").mockReturnValue(1 - Number.EPSILON);
        const requests: string[] = [];
        const transport = server.current;
        const fetch = transport.fetch.bind(transport);
        const replay = { epoch: null as string | null };
        transport.fetch = async (path: string, init?: RequestInit) => {
            const url = new URL(path, "http://test");
            if (url.pathname === "/api/resources/revisions") {
                requests.push(path);
                if (url.searchParams.has("since")) {
                    return Response.json(
                        replay.epoch
                            ? { epoch: replay.epoch, cursor: store.cursor() }
                            : store.listChanges(
                                  Number(url.searchParams.get("since")),
                                  Number(url.searchParams.get("until")),
                                  url.searchParams.get("epoch")!,
                              ),
                    );
                }
            }
            return fetch(path, init);
        };
        const hello = (ws: InstanceType<typeof FakeSocket>) =>
            ws.frame({
                type: "hello",
                epoch: store.epoch(),
                cursor: store.cursor(),
                digest: revisionDigest(store.listRevisions()),
                streaming: [],
                memoryTasks: [],
            });
        feed.startEventFeed();
        await vi.advanceTimersByTimeAsync(0);
        let ws = FakeSocket.instances.at(-1)!;
        ws.open();
        hello(ws);
        await vi.advanceTimersByTimeAsync(0);
        expect(requests).toEqual([]);
        requests.length = 0;
        return {
            store,
            feed,
            requests,
            replay,
            task() {
                ws.frame({
                    type: "memoryTask",
                    epoch: store.epoch(),
                    characterId: "c",
                    chatId: "k",
                    status: { taskId: "t", state: "running", done: 0, total: 1 },
                });
            },
            async reconnect(delay = 1000) {
                const previous = ws;
                ws.close();
                await vi.advanceTimersByTimeAsync(delay);
                ws = FakeSocket.instances.at(-1)!;
                expect(ws).not.toBe(previous);
                ws.open();
                hello(ws);
                await vi.advanceTimersByTimeAsync(0);
            },
        };
    }

    it("replays a deletion and recreation into held chats while keeping the old incarnation fenced until hydration", async () => {
        const { fake, live, chat, texts } = await boot();
        live.paused = true;
        const connection = await connectFeed(fake);
        const tasks = await import("../../process/memoryTasks.svelte");
        try {
            const since = connection.store.cursor();
            const oldRevision = chat.heldChatRevision(refK);
            connection.task();
            expect(tasks.memoryTaskFenced(refK)).toBe(true);
            // A sibling that is not in the trash lets both chats be deleted for good.
            fake.store.applyChanges({ chats: [create("c", "x")] });
            for (const chatId of ["j", "k"]) fake.deleteChatForever("c", chatId);
            fake.store.applyChanges({ chats: [create("c", "k", [m("new", "Recreated")])] });
            const until = connection.store.cursor();
            await connection.reconnect();
            expect(connection.requests).toEqual([
                `/api/resources/revisions?since=${since}&until=${until}&epoch=${connection.store.epoch()}`,
            ]);
            // Reconciliation has only advertised the new incarnation; the old loaded copy is still held.
            expect(chat.heldChatRevision(refK)).toBe(oldRevision);
            expect(tasks.memoryTaskFenced(refK)).toBe(true);
            await settle(fake);
            expect(chat.chatEntry({ chaId: "c", chatId: "j" })).toBeUndefined();
            expect(chat.findChat({ chaId: "c", chatId: "j" })).toBeUndefined();
            expect(texts("c", "k")).toEqual(["Recreated"]);
            expect(chat.heldChatRevision(refK)).toBe(fake.chat("c", "k")!.revision);
            expect(tasks.memoryTaskFenced(refK)).toBe(false);
            expect(fake.batchCount()).toBe(0);
            expect(connection.requests).toHaveLength(1);
        } finally {
            connection.feed.stopEventFeed();
        }
    });

    it("halts on another epoch's replay, clears memory fences and advertised revisions, and sends no further writes", async () => {
        const { fake, live, settings, sync } = await boot();
        live.paused = true;
        const connection = await connectFeed(fake);
        const tasks = await import("../../process/memoryTasks.svelte");
        try {
            connection.task();
            expect(tasks.memoryTaskFenced(refK)).toBe(true);
            editUi(fake, { zoomsize: 175 });
            connection.replay.epoch = "restored-epoch";
            await connection.reconnect();
            expect(connection.requests).toHaveLength(1);
            expect(connection.requests[0]).toContain("?since=");
            expect(tasks.memoryTaskFenced(refK)).toBe(false);
            expect(alerts.terminal).toHaveBeenCalledExactlyOnceWith("restored");
            expect(settings.ui.zoomsize).not.toBe(175);
            settings.ui.iconsize = 44;
            await expect(sync.flushResources()).rejects.toThrow("Saving stopped: the server data was restored");
            expect(fake.batchCount()).toBe(0);
            connection.replay.epoch = null;
            // The failed reconcile kept the doubled backoff; its old advertised evidence is unusable.
            await connection.reconnect(2000);
            expect(connection.requests).toHaveLength(2);
            expect(connection.requests[1]).toBe("/api/resources/revisions");
        } finally {
            connection.feed.stopEventFeed();
        }
    });
});

describe("feed refreshes of held windows", () => {
    async function windowed(end = 300) {
        const rows = Array.from({ length: 300 }, (_, i) => m(`m${i}`, `row ${i}`));
        const h = await boot({
            prepare: (fake) =>
                fake.chatBatch([
                    {
                        characterId: "c",
                        chatId: "k",
                        baseRevision: fake.chat("c", "k")!.revision,
                        ops: [{ op: "replace", chat: chat("k", rows) }],
                    },
                ]),
        });
        expect(await h.chat.loadChatWindow(refK, { startIndex: 100, limit: end - 100 })).toBe(true);
        h.fake.requests.length = 0;
        h.fake.feedEvents.length = 0;
        const read = vi.spyOn(h.client, "readRefs");
        return { ...h, rows, read };
    }
    function replace(h: Awaited<ReturnType<typeof windowed>>, rows: any[]) {
        h.fake.chatBatch([
            {
                characterId: "c",
                chatId: "k",
                baseRevision: h.fake.chat("c", "k")!.revision,
                ops: [{ op: "replace", chat: chat("k", rows) }],
            },
        ]);
    }

    it.each([
        ["idle", "detached"],
        ["deferred", "detached"],
        ["idle", "tail"],
        ["deferred", "tail"],
        ["preflight", "missing anchor"],
    ] as const)("refreshes %s %s coverage with hydrated memos and true tail activity", async (path, coverage) => {
        const detached = coverage !== "tail";
        const h = await windowed(detached ? 180 : 300);
        h.live.paused = true;
        const memo = (text: string) => ({ note: { text, createdAt: 1, updatedAt: 2 } });
        const write = (rows: any[], text: string) =>
            h.fake.chatBatch([
                {
                    characterId: "c",
                    chatId: "k",
                    baseRevision: h.fake.chat("c", "k")!.revision,
                    ops: [{ op: "replace", chat: { ...chat("k", rows), memos: memo(text), oocLog: {} } }],
                },
            ]);
        write(h.rows, "before");
        await h.chat.loadChatWindow(refK, { startIndex: 100, limit: detached ? 80 : 200 });
        await h.chat.ensureChatMetaLoaded(refK, ["memos"]);
        h.live.queue.length = 0;
        h.read.mockClear();
        if (path === "deferred") {
            h.chat.applyServerGeneration(refK, {
                jobId: "J",
                messageId: detached ? "m179" : "m299",
                generationId: "g",
                text: "stream",
                seq: 0,
            });
            h.chat.removeMessages(refK, ["m150", "m151"]);
        }
        const rows = [
            ...h.rows.slice(2).filter((row) => coverage !== "missing anchor" || row.chatId !== "m100"),
            ...Array.from({ length: 120 }, (_, i) => ({ ...m(`m${300 + i}`, `row ${300 + i}`), time: 300 + i })),
        ];
        write(rows, "fresh memo");
        if (path === "deferred") {
            h.chat.recoverChatConflicts(h.chat.takeChatWork(new Set()), new Set(["c\u0000k"]), new Set(), [
                h.fake.chat("c", "k")!,
            ]);
            expect(h.chat.isChatDeferred("c\u0000k")).toBe(true);
            h.chat.endServerJob("J");
        } else {
            h.flushFeed();
        }
        if (path === "preflight") expect(await h.sync.refreshStaleChat(refK)).toBe(true);
        else await settle(h.fake);
        const windows = h.read.mock.calls.flatMap(([, options]) => options?.chatWindows ?? []);
        expect(windows).toEqual([
            detached
                ? {
                      characterId: "c",
                      id: "k",
                      fromMessageId: "m100",
                      startIndex: 100,
                      limit: 80,
                      omitMeta: ["oocLog"],
                  }
                : { characterId: "c", id: "k", tailFromMessageId: "m100", omitMeta: ["oocLog"] },
        ]);
        expect(h.read.mock.calls.flatMap(([, options]) => options?.chats ?? [])).toEqual([]);
        if (detached) {
            const request = h.read.mock.calls.find(([, options]) => options?.chatWindows?.length)![1]!;
            expect(request.chatSummaries).toEqual([{ characterId: "c", id: "k" }]);
        }
        const first = coverage === "missing anchor" ? 103 : 100;
        const count = detached ? 80 : 320;
        expect(h.chat.findChat(refK)?.message.map((row) => row.chatId)).toEqual(
            Array.from({ length: count }, (_, i) => `m${first + i}`),
        );
        expect(h.chat.chatWindow(refK)).toMatchObject({
            startIndex: coverage === "missing anchor" ? 100 : 98,
            totalMessages: coverage === "missing anchor" ? 417 : 418,
            hasNewer: detached,
            omittedMeta: ["oocLog"],
        });
        expect(h.chat.findChat(refK)?.memos).toEqual(memo("fresh memo"));
        expect(h.chat.findChat(refK)?.oocLog).toBeUndefined();
        expect(h.chat.chatSummaryList("c").find((entry) => entry.id === "k")).toMatchObject({
            lastMessageAt: 419,
            lastMessagePreview: "row 419",
        });
        expect(h.chat.characterLastChattedAt("c")).toBe(419);
        expect(h.chat.isChatDeferred("c\u0000k")).toBe(false);
    });

    it.each([
        { end: 180, cut: 90, view: "detached window" },
        { end: 300, cut: 100, view: "entire held tail" },
    ])("shows the surviving tail after another tab removes the $view", async ({ end, cut }) => {
        const h = await windowed(end);
        const drafts = await import("../messageEditorDrafts.svelte");
        const survivor = drafts.openMessageEditorDraft(refK, "m1", "message", { base: "row 1", text: "unsaved" });
        const removed = drafts.openMessageEditorDraft(refK, "m150", "message", { base: "row 150", text: "removed" });
        h.fake.chatBatch([
            {
                characterId: "c",
                chatId: "k",
                baseRevision: h.fake.chat("c", "k")!.revision,
                ops: [{ op: "remove", ids: h.rows.slice(cut).map((row) => row.chatId) }],
            },
        ]);
        await settle(h.fake);

        expect(h.chat.isChatBehind(refK)).toBe(false);
        expect(h.chat.heldChatRevision(refK)).toBe(h.fake.chat("c", "k")!.revision);
        expect(h.chat.findChat(refK)?.message).toHaveLength(80);
        expect(h.chat.chatWindow(refK)).toMatchObject({ startIndex: cut - 80, totalMessages: cut, hasNewer: false });
        expect(h.chat.chatSummaryList("c").find((entry) => entry.id === "k")?.lastMessagePreview).toBe(
            `row ${cut - 1}`,
        );
        expect((await h.chat.ensureChatTailLoaded(refK)).message.at(-1)).toEqual(h.rows[cut - 1]);
        expect(drafts.findMessageEditorDraft(refK, "m1", "message")).toBe(survivor);
        if (end === 300) expect(removed.open).toBe(false);
        expect(h.read.mock.calls.flatMap(([, options]) => options?.chats ?? [])).toEqual([]);
        expect(h.read.mock.calls.flatMap(([, options]) => options?.chatWindows ?? [])).toHaveLength(
            end === 300 ? 1 : 2,
        );
        expect(h.fake.batchCount()).toBe(0);
    });

    it("takes fresh metadata when the chat changes between a displaced window and its tail read", async () => {
        const h = await windowed(180);
        replace(h, h.rows.slice(0, 90));
        const revision = h.fake.chat("c", "k")!.revision;
        h.live.paused = true;
        h.intercept.afterApply = () => {
            h.fake.chatBatch([
                {
                    characterId: "c",
                    chatId: "k",
                    baseRevision: revision,
                    ops: [
                        { op: "meta", set: { note: "newer note" } },
                        { op: "setText", id: "m89", text: "newer row" },
                    ],
                },
            ]);
        };
        expect(await h.sync.refreshStaleChat(refK)).toBe(true);
        expect(h.read.mock.calls[1][1]?.chatWindows?.[0]).toMatchObject({ limit: 80, metaIfNotRevision: revision });
        expect(h.chat.findChat(refK)?.note).toBe("newer note");
        expect(h.chat.findChat(refK)?.message.at(-1)?.data).toBe("newer row");
        expect(h.chat.heldChatRevision(refK)).toBe(h.fake.chat("c", "k")!.revision);
    });

    it("accepts an emptied chat without another read", async () => {
        const h = await windowed(180);
        replace(h, []);
        await settle(h.fake);
        expect(h.chat.isChatBehind(refK)).toBe(false);
        expect(h.chat.findChat(refK)?.message).toEqual([]);
        expect(h.read).toHaveBeenCalledOnce();
    });

    it("keeps an in-flight full hydration complete when an earlier window refresh answers", async () => {
        const h = await windowed();
        h.chat.markChatStale(refK);
        h.intercept.hold = (path) => path === "/api/resources/read";
        const refresh = h.sync.refreshStaleChat(refK);
        await vi.advanceTimersByTimeAsync(0);
        expect(h.intercept.release).not.toBeNull();
        await h.chat.ensureFullChatLoaded(refK);
        expect(h.chat.chatWindow(refK)).toBeUndefined();
        h.intercept.release!();
        expect(await refresh).toBe(false);
        expect(h.chat.chatWindow(refK)).toBeUndefined();
        expect(h.chat.findChat(refK)?.message).toHaveLength(300);
        expect(h.chat.isChatStale(refK)).toBe(true);
        h.read.mockClear();
        expect(await h.sync.refreshStaleChat(refK)).toBe(true);
        expect(h.read.mock.calls.flatMap(([, options]) => options?.chats ?? [])).toEqual([
            { characterId: "c", id: "k" },
        ]);
        expect(h.read.mock.calls.flatMap(([, options]) => options?.chatWindows ?? [])).toEqual([]);
    });

    it.each(["held", "newer"] as const)(
        "preserves memos hydrated while a refresh of the %s revision waits",
        async (revision) => {
            const h = await windowed();
            h.live.paused = true;
            const writeMemo = (text: string) =>
                h.fake.chatBatch([
                    {
                        characterId: "c",
                        chatId: "k",
                        baseRevision: h.fake.chat("c", "k")!.revision,
                        ops: [
                            {
                                op: "replace",
                                chat: { ...chat("k", h.rows), memos: { note: { text, createdAt: 1, updatedAt: 2 } } },
                            },
                        ],
                    },
                ]);
            writeMemo("held memo");
            await h.chat.loadChatWindow(refK, { startIndex: 100, limit: 200 });
            // The metadata read captures the held revision, then waits while the refresh is issued.
            h.intercept.hold = (path) => path === "/api/resources/read";
            const metadata = h.chat.ensureChatMetaLoaded(refK, ["memos"]);
            await vi.advanceTimersByTimeAsync(0);
            const releaseMeta = h.intercept.release!;
            if (revision === "newer") writeMemo("newer memo");
            h.chat.markChatStale(refK);
            h.intercept.hold = (path) => path === "/api/resources/read";
            const refresh = h.sync.refreshStaleChat(refK);
            await vi.advanceTimersByTimeAsync(0);
            const releaseRefresh = h.intercept.release!;
            releaseMeta();
            await metadata;
            expect(h.chat.findChat(refK)?.memos?.note.text).toBe("held memo");
            releaseRefresh();
            expect(await refresh).toBe(revision === "held");
            expect(h.chat.findChat(refK)?.memos?.note.text).toBe("held memo");
            expect(h.chat.chatWindow(refK)?.omittedMeta).toEqual(["oocLog"]);
            if (revision === "newer") {
                expect(h.chat.isChatStale(refK)).toBe(true);
                h.read.mockClear();
                expect(await h.sync.refreshStaleChat(refK)).toBe(true);
                expect(h.read.mock.calls[0][1]?.chatWindows?.[0]?.omitMeta).toEqual(["oocLog"]);
                expect(h.chat.findChat(refK)?.memos?.note.text).toBe("newer memo");
            }
            expect(h.chat.findChat(refK)?.oocLog).toBeUndefined();
        },
    );

    it.each(["jump", "send tail"] as const)("does not reinstall a refresh slice replaced by %s", async (action) => {
        const h = await windowed(180);
        h.chat.markChatStale(refK);
        h.intercept.hold = (path) => path === "/api/resources/read";
        const refresh = h.sync.refreshStaleChat(refK);
        await vi.advanceTimersByTimeAsync(0);
        expect(h.intercept.release).not.toBeNull();
        if (action === "send tail") await h.chat.ensureChatTailLoaded(refK);
        else await h.chat.loadChatWindow(refK, { startIndex: 20, limit: 80 });
        const before = JSON.parse(JSON.stringify({ body: h.chat.findChat(refK), window: h.chat.chatWindow(refK) }));
        h.intercept.release!();
        await refresh;
        expect({ body: h.chat.findChat(refK), window: h.chat.chatWindow(refK) }).toEqual(before);
    });

    it.each(["restore halt", "another epoch"] as const)("rejects job window hydration after %s", async (reason) => {
        const h = await windowed();
        const answer = h.fake.store.readRefs([], { chatWindows: [{ characterId: "c", id: "k", limit: 80 }] })
            .chatWindows![0];
        if (!("totalMessages" in answer) || answer.revision === null) throw new Error("Expected window");
        const before = JSON.parse(JSON.stringify({ body: h.chat.findChat(refK), window: h.chat.chatWindow(refK) }));
        if (reason === "restore halt") h.client.epochMismatch("restored-epoch");
        if (reason === "another epoch") h.client.setResourceEpoch("aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee");
        expect(h.sync.applyWindowHydration(answer)).toBe("old");
        expect({ body: h.chat.findChat(refK), window: h.chat.chatWindow(refK) }).toEqual(before);
    });

    it.each(["idle refresh", "row manifest fallback", "deferred reload", "unsupported window read"])(
        "keeps surviving held rows and new rows through a tail %s",
        async (path) => {
            const h = await windowed();
            const { fake, sync, chat, rows, read } = h;
            const baseRevision = chat.heldChatRevision(refK)!;
            h.live.paused = true;
            if (path === "deferred reload") {
                chat.applyServerGeneration(refK, {
                    jobId: "J",
                    messageId: "m299",
                    generationId: "g",
                    text: "stream",
                    seq: 0,
                });
                chat.removeMessages(refK, ["m250", "m251"]);
            }
            const replacement = [...rows.slice(2, 250), ...rows.slice(251), m("new", "new row")];
            replace(h, replacement);
            const remote = fake.chat("c", "k")!;
            if (path === "deferred reload") {
                chat.recoverChatConflicts(chat.takeChatWork(new Set()), new Set(["c\u0000k"]), new Set(), [remote]);
                expect(chat.isChatDeferred("c\u0000k")).toBe(true);
                chat.endServerJob("J");
            } else if (path === "row manifest fallback") {
                const event = fake.feedEvents.at(-1)!;
                if (event.type !== "change") throw new Error("Expected change");
                sync.noteRemoteChanges({
                    ...event.changes,
                    chats: [
                        {
                            characterId: "c",
                            id: "k",
                            revision: remote.revision,
                            rows: { baseRevision, changed: ["m299"], removed: [], count: 298, meta: [] },
                        },
                    ],
                });
                read.mockResolvedValueOnce({ epoch: fake.store.epoch(), items: [], chatRows: [] });
            } else {
                if (path === "unsupported window read")
                    read.mockResolvedValueOnce({ epoch: fake.store.epoch(), items: [] });
                h.flushFeed();
            }
            await settle(fake);
            expect(chat.findChat(refK)?.message.map((row) => row.chatId)).toEqual(
                [...rows.slice(100, 250), ...rows.slice(251), m("new", "new row")].map((row) => row.chatId),
            );
            expect(chat.chatWindow(refK)).toMatchObject({ startIndex: 98, totalMessages: 298, hasNewer: false });
            const requests = read.mock.calls.map(([, options]) => options);
            expect(
                requests.some((options) =>
                    options?.chatWindows?.some((ref) => ref.characterId === "c" && ref.id === "k"),
                ),
            ).toBe(true);
            expect(requests.some((options) => options?.chats?.length)).toBe(path === "unsupported window read");
            if (path === "row manifest fallback") expect(requests[0]?.chatRows?.[0]?.messageIds).toEqual(["m299"]);
            expect(chat.heldChatRevision(refK)).toBe(remote.revision);
            expect(chat.idleChatRefreshes()).not.toContainEqual(refK);
            expect(chat.isChatDeferred("c\u0000k")).toBe(false);
            expect(fake.batchCount()).toBe(0);
            if (path === "deferred reload") expect(chat.chatDiscardsSince(0)).toEqual(["c/k"]);
            else noNotice();
        },
    );

    it("keeps whole refresh reads for a complete chat", async () => {
        const h = await windowed(180);
        await h.chat.ensureFullChatLoaded(refK);
        h.read.mockClear();
        replace(h, [...h.rows, m("new", "new row")]);
        await settle(h.fake);
        expect(h.read.mock.calls.some(([, options]) => options?.chats?.some((ref) => ref.id === "k"))).toBe(true);
        expect(h.read.mock.calls.some(([, options]) => options?.chatWindows?.length)).toBe(false);
        expect(h.chat.findChat(refK)?.message).toHaveLength(301);
        expect(h.chat.chatWindow(refK)).toBeUndefined();
        noNotice();
    });

    it("fences tail refreshes against newer notices, feed locks, and local work, then accepts a gone chat", async () => {
        const h = await windowed();
        replace(h, [...h.rows, m("first", "first remote row")]);
        h.intercept.hold = (path) => path === "/api/resources/read";
        const first = h.sync.refreshStaleChat(refK);
        await vi.advanceTimersByTimeAsync(0);
        expect(h.intercept.release).not.toBeNull();
        const release = h.intercept.release!;
        // A later feed snapshot must win over the empty streaming list on the earlier read.
        h.chat.replaceFeedLocks([
            {
                characterId: "c",
                id: "k",
                streaming: [{ messageId: "m299", generationId: "g", seq: 0 }],
                revision: h.fake.chat("c", "k")!.revision,
            },
        ]);
        replace(h, [...h.rows, m("first", "first remote row"), m("second", "second remote row")]);
        release();
        await first;
        expect(h.chat.isMessageLocked(refK, "m299")).toBe(true);
        expect(h.chat.idleChatRefreshes()).toContainEqual(refK);
        expect(await h.sync.refreshStaleChat(refK)).toBe(true);
        expect(h.chat.findChat(refK)?.message.at(-1)?.chatId).toBe("second");
        expect(h.chat.isMessageLocked(refK, "m299")).toBe(false);
        expect(h.chat.chatWindow(refK)?.startIndex).toBe(100);

        replace(h, [...h.rows, m("third", "third remote row")]);
        h.intercept.hold = (path) => path === "/api/resources/read";
        const pending = h.sync.refreshStaleChat(refK);
        await vi.advanceTimersByTimeAsync(0);
        h.chat.setChatMeta(refK, { note: "local note" });
        h.intercept.release!();
        expect(await pending).toBe(false);
        expect(h.chat.findChat(refK)?.note).toBe("local note");
        expect(h.chat.findChat(refK)?.message.at(-1)?.chatId).toBe("second");
        // Settle the local work before admitting the deletion, just as for whole reads.
        await h.sync.flushResources();
        h.live.paused = true;
        h.fake.deleteChatForever("c", "k");
        h.read.mockClear();
        h.sync.noteRemoteChanges({
            resources: [],
            chats: [{ characterId: "c", id: "k", revision: null }],
            chatOrders: [],
        });
        await h.sync.refreshStaleChat(refK);
        expect(h.read.mock.calls[0][1]?.chatWindows?.[0]?.id).toBe("k");
        expect(h.chat.chatEntry(refK)).toBeUndefined();
        expect(h.chat.findChat(refK)).toBeUndefined();
    });
});
