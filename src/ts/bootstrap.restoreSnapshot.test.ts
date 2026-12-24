import { expectedTextEdit } from "./storage/tests/expectedTextEdit";
import { tick } from "svelte";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createBootPageEnvironment } from "./tests/bootstrapPage";
import { StoreBackedServer } from "./storage/tests/storeBackedServer";
import { recoveryBootServer } from "./storage/tests/recoveryBootServer";
import { m, plain, refK, SAVE_DEBOUNCE_MS, warmModules } from "./storage/tests/mutationStoresHarness";

const io = vi.hoisted(() => ({
    fetch: null as null | ((path: string, init?: RequestInit) => Promise<Response>),
    alertError: vi.fn(),
    alertTerminal: vi.fn(async () => {}),
}));
vi.mock("./storage/serverAuth", async () =>
    (await import("./tests/bootMocks")).createBootMock("serverAuth", {
        authFetch: (path, init) => io.fetch!(path, init),
    }),
);
vi.mock("./alert", async () =>
    (await import("./tests/alertMock")).createAlertMock({ alertError: io.alertError, alertTerminal: io.alertTerminal }),
);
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

const UI = "ui\0main";
const CHARACTER = "characters\0c";
let server: StoreBackedServer;
let browser: ReturnType<typeof createBootPageEnvironment>;
const previousServers: StoreBackedServer[] = [];

beforeAll(() =>
    warmModules(async () => {
        const seed = await StoreBackedServer.create();
        await recoveryBootServer(seed);
        seed.close();
        await import("./bootstrap");
        await import("./process/chatStatus.svelte");
        await import("./storage/journalRecovery");
    }),
);

beforeEach(async () => {
    browser = createBootPageEnvironment(io.alertError);
    server = await restoredServer("original");
    io.fetch = (await recoveryBootServer(server)).fetch;
});

async function restoredServer(label: string) {
    const result = await StoreBackedServer.create();
    result.set("ui", "main", { ...result.record("ui", "main")!.data, didFirstSetup: true, theme: `${label} theme` });
    result.set("modules", "main", []);
    result.set("plugins", "main", []);
    result.set("characters", "c", { chaId: "c", name: "Server character", desc: `${label} description` });
    result.set("characterOrder", "main", ["c"]);
    result.store.applyChanges({
        chats: ["k", "j"].map((chatId) => ({
            characterId: "c",
            chatId,
            baseRevision: null,
            ops: [
                {
                    op: "create",
                    chat: { id: chatId, name: chatId, note: "", localLore: [], message: [m("a", `${label} message`)] },
                },
            ],
        })),
    });
    return result;
}

afterEach(async () => {
    for (const previous of previousServers) previous.releaseBatch?.();
    server?.releaseBatch?.();
    server?.releaseBatchResponse?.();
    await browser.close();
    await browser.restore();
    server?.close();
    previousServers.splice(0).forEach((previous) => previous.close());
});

it("clears expired OOC partials and deleted chat drafts without opening the OOC panel", async () => {
    const prefix = `risu:ooc-partial:${server.store.epoch()}:`;
    const old = 'risu:ooc-partial:previous:["c","k"]:id';
    const draft = prefix + '["c","k"]:id';
    const sibling = prefix + '["c","j"]:id';
    for (const key of [old, draft, sibling]) localStorage.setItem(key, "draft");
    const { chat } = await browser.boot();
    expect.soft(localStorage.getItem(old)).toBeNull();
    expect(localStorage.getItem(draft)).toBe("draft");
    chat.settleDeletedChat(refK, chat.chatReadRevision(refK)!);
    expect.soft(localStorage.getItem(draft)).toBeNull();
    expect(localStorage.getItem(sibling)).toBe("draft");
});

it("keeps a recovered OOC draft until the window's omitted log confirms the question is missing", async () => {
    const key = `risu:ooc-partial:${server.store.epoch()}:["c","k"]:id`;
    const target = { characterId: "c", chatId: "k" };
    const question = { id: "id", segment: "segment", anchorMessageId: null, question: "What happened?", time: 1 };
    server.chatBatch([
        {
            ...target,
            baseRevision: server.chat("c", "k")!.revision,
            ops: [{ op: "meta", merge: { oocLog: { id: question } } }],
        },
    ]);
    const revision = server.chat("c", "k")!.revision;
    localStorage.setItem(key, JSON.stringify({ exchangeId: "id", text: "Partial", time: 1, revision }));
    server.chatBatch([{ ...target, baseRevision: revision, ops: [{ op: "meta", mergeUnset: { oocLog: ["id"] } }] }]);
    const { chat } = await browser.boot();
    await chat.ensureChatWindowLoaded(refK);
    expect(chat.chatWindow(refK)?.omittedMeta).toContain("oocLog");
    const { readOocState } = await import("./ooc/oocSession.svelte");
    const state = readOocState(refK);
    await tick();
    expect(state.streamingText).toBe("Partial");
    await chat.ensureChatMetaLoaded(refK, ["oocLog"]);
    await tick();
    expect(state.streamingText).toBe("");
    expect(localStorage.getItem(key)).toBeNull();
});

describe("boot plugin permissions", () => {
    it("installs boot grants before browser-local import without a permissions read", async () => {
        server.set("pluginPermissions", "main", {
            grants: { boot: true },
            lastGrantTime: { boot_lastGrantTime: 42 },
        });
        const permissions = await import("./plugins/apiV3/permissionStore");
        const { importBrowserLocalData } = await import("./storage/browserLocalImport");
        let beforeImport: [boolean, number | undefined] | undefined;
        vi.mocked(importBrowserLocalData).mockImplementationOnce(async () => {
            beforeImport = [permissions.hasPermissionGrant("boot"), permissions.getLastGrantTime("boot_lastGrantTime")];
        });

        await browser.boot();
        expect(beforeImport).toEqual([true, 42]);
        expect(permissions.hasPermissionGrant("boot")).toBe(true);
        expect(permissions.getLastGrantTime("boot_lastGrantTime")).toBe(42);
        expect(
            server.requests.filter(
                ({ method, path }) => method === "GET" && path === "/api/resources/pluginPermissions/main",
            ),
        ).toEqual([]);
    });

    it("picks up a grant committed between the boot read and the first hello reconcile", async () => {
        server.set("pluginPermissions", "main", { grants: { boot: true }, lastGrantTime: {} });
        const permissions = await import("./plugins/apiV3/permissionStore");
        const { importBrowserLocalData } = await import("./storage/browserLocalImport");
        vi.mocked(importBrowserLocalData).mockImplementationOnce(async () => {
            // The boot answer has been read, but the event feed has not started yet.
            server.set("pluginPermissions", "main", {
                grants: { boot: true, remote: true },
                lastGrantTime: { remote_lastGrantTime: 99 },
            });
        });
        const current = await browser.boot();
        expect(permissions.hasPermissionGrant("boot")).toBe(true);
        expect(permissions.hasPermissionGrant("remote")).toBe(false);
        server.requests.length = 0;

        // The first hello hands its revision listing to this public boundary. The boot has
        // registered the real permission owner; an empty write waits for its queued refresh.
        current.sync.reconcileRemote(server.store.listRevisions());
        await permissions.recordPermissionGrants({});

        expect(permissions.hasPermissionGrant("remote")).toBe(true);
        expect(permissions.getLastGrantTime("remote_lastGrantTime")).toBe(99);
        expect(
            server.requests
                .filter(({ path }) => path === "/api/resources/pluginPermissions/main")
                .map(({ method }) => method),
        ).toEqual(["GET"]);
    });
});

describe("boot after a restore snapshot", () => {
    it("lists every old-epoch snapshot entry as an export-only draft without replaying its intent", async () => {
        const first = await browser.boot();
        await tick();
        await first.sync.flushResources();
        await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
        await browser.drain();
        await first.chat.ensureChatLoaded(refK);
        const oldEpoch = server.store.epoch();
        const tabId = first.journal.tabId;
        const ui = plain(server.record("ui", "main"));
        const character = plain(server.record("characters", "c"));
        const chatBase = server.chat("c", "k")!.revision;
        const orderBase = server.order("c")!.revision;
        server.failNext = {
            status: 400,
            times: 1,
            match: (path) => path === "/api/resources/batch",
            body: { error: "ops[0]: refused description" },
        };
        first.characters.updateCharacter("c", { desc: "refused description" });
        await vi.advanceTimersByTimeAsync(1000);
        await browser.drain();
        expect(first.sync.refusedItems()).toEqual([
            expect.objectContaining({ resourceKind: "characters", id: "c", reason: "ops[0]: refused description" }),
        ]);
        io.alertError.mockClear();
        server.holdNextBatch = true;
        first.settings.ui.theme = "sent theme";
        await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
        expect(server.releaseBatch).not.toBeNull();
        await browser.drain();
        first.settings.ui.theme = "unsent theme";
        first.chat.setMessageText(refK, "a", "unsent message");
        first.chat.reorderChats("c", ["j", "k"]);

        // A restore replaces the server's entire store. A subsequent read announces its new epoch.
        const previous = server;
        previousServers.push(previous);
        server = await restoredServer("restored");
        io.fetch = (await recoveryBootServer(server)).fetch;
        expect(server.store.epoch()).not.toBe(oldEpoch);
        const client = await import("./storage/resourceClient");
        await expect(client.getResource("ui", "main")).rejects.toBeInstanceOf(client.ResourceEpochMismatchError);
        await browser.drain();
        expect(io.alertTerminal).toHaveBeenCalledOnce();
        expect(location.reload).toHaveBeenCalledOnce();
        const snapshot = await first.journal.readOwn();
        expect(snapshot).toHaveLength(4);
        // Assert the live edits, not merely whichever rows the implementation happened to retain.
        const intent = (theme: string) => ({
            op: "update",
            baseRevision: ui.revision,
            text: JSON.stringify({ ...ui.data, theme }),
        });
        expect(
            snapshot.map(({ scope, target, epoch, layers }) => ({
                scope,
                target,
                epoch,
                // What leads back to the saved copy has its own test in the journal's.
                layers: Object.fromEntries(
                    Object.entries(layers).map(([name, layer]) => {
                        const { before: _before, ...value } = layer.value;
                        return [name, value];
                    }),
                ),
            })),
        ).toEqual(
            expect.arrayContaining([
                {
                    scope: "record",
                    target: UI,
                    epoch: oldEpoch,
                    layers: {
                        sent: { ...intent("sent theme"), dispatched: true, inDoubt: false },
                        latest: intent("unsent theme"),
                    },
                },
                {
                    scope: "record",
                    target: CHARACTER,
                    epoch: oldEpoch,
                    layers: {
                        refused: {
                            op: "update",
                            text: JSON.stringify({ ...character.data, desc: "refused description" }),
                            reason: "ops[0]: refused description",
                        },
                    },
                },
                {
                    scope: "chat",
                    target: "c\0k",
                    epoch: oldEpoch,
                    layers: {
                        pending: {
                            ops: [
                                {
                                    op: expectedTextEdit("a", "original message", "unsent message"),
                                    before: { value: "original message" },
                                },
                            ],
                            baseRevision: chatBase,
                            groupId: expect.any(String),
                        },
                    },
                },
                {
                    scope: "order",
                    target: "c",
                    epoch: oldEpoch,
                    layers: { latest: { ids: ["j", "k"], baseRevision: orderBase } },
                },
            ]),
        );
        previous.releaseBatch!();
        await browser.drain();
        expect(await first.journal.readOwn()).toEqual(snapshot);
        await browser.close();
        expect(browser.locks.held().filter((name) => name.startsWith("risu-journal-owner:"))).toEqual([]);
        vi.resetModules();
        server.requests.length = 0;

        const second = await browser.boot();
        expect(second.journal.tabId).toBe(tabId);
        const { recoveryDraftDetails } = await import("./storage/journalRecovery");
        const { language } = await import("../lang");
        const drafts = await second.journal.listDrafts();
        expect(drafts).toHaveLength(4);
        expect(second.recoveryDrafts.entries).toHaveLength(4);
        for (const row of snapshot) {
            const expected = { scope: row.scope, target: row.target, epoch: oldEpoch, layers: row.layers };
            expect(drafts).toContainEqual(expect.objectContaining(expected));
            expect(second.recoveryDrafts.entries).toContainEqual(
                expect.objectContaining({ ...expected, otherEpoch: true }),
            );
        }
        for (const draft of drafts) {
            expect(recoveryDraftDetails(draft)).toMatchObject({
                canApply: false,
                reason: language.recoveryDrafts.otherEpoch,
            });
        }
        expect(await second.journal.readOwn()).toEqual([]);
        expect(second.settings.ui.theme).toBe("restored theme");
        expect(second.characters.findCharacter("c")).toMatchObject({ desc: "restored description" });
        expect((await second.chat.ensureChatLoaded(refK))!.message).toEqual([m("a", "restored message")]);
        expect(second.chat.chatList("c").map((chat) => chat.id)).toEqual(["k", "j"]);
        await tick();
        await second.sync.flushResources();
        await vi.advanceTimersByTimeAsync(5000);
        await browser.drain();
        expect(server.batchBodies()).toEqual([]);
        expect(await second.journal.listDrafts()).toEqual(drafts);
        expect(await second.journal.readOwn()).toEqual([]);
    });
});
