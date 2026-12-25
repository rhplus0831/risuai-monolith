import { IDBFactory, IDBKeyRange, IDBObjectStore } from "fake-indexeddb";
import { tick } from "svelte";
import { get } from "svelte/store";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Chat } from "../../../../shared/database.ts";
import { captureResumeListeners } from "../../network/tests/eventSocket";
import { createFakeLockManager } from "./fakeLockManager";
import { warmMutationGraph } from "./mutationStoresHarness";
import { createResourceSyncLifecycle } from "./resourceSyncLifecycle";
import { StoreBackedServer } from "./storeBackedServer";

// Another writer's commit reaches this tab as a change set from the server's live-update feed
// (`network/eventFeed.ts` hands each `change` frame of the loaded epoch to `noteRemoteChanges`),
// and the chat is read again once it is idle here (`noteRemoteChat` with the announced revision,
// `idleChatRefreshes`, `finishIdleChatRefresh` with the notice sequence taken before the read). The
// tests call `noteRemoteChanges` directly at that boundary with the revision the server store
// holds; the socket, its epoch filtering, and its frame parsing are outside this file. A send whose
// flush is refused because a change waits for another tab's job shows `chatGenerating`
// (`GenerationBlockedError`). A follow of this tab's job that is lost (the server out of reach) or
// gone (the job unknown) reads the chat again itself, whether or not the job still locked anything
// in it, so the reply the job left shows and the chat's controls are free without opening another
// chat. The save adapter, the chat module, the job transport, and `runServerJob` run for real
// against the real server store guarded by the real generation lock.

const { server, alerts } = vi.hoisted(() => ({
    server: { current: null as any },
    alerts: { error: vi.fn(), normal: vi.fn(), normalWait: vi.fn(async () => undefined) },
}));

vi.mock("../serverAuth", async () =>
    (await import("./serverAuthMock")).createServerAuthMockForFetch((path, init) => server.current.fetch(path, init)),
);
vi.mock("../../alert", async (importOriginal) => {
    // The real reload notice store (its latch until dismissed), each request also recorded on `alerts.normal`.
    const actual = await importOriginal<typeof import("../../alert")>();
    return (await import("src/ts/tests/alertMock")).createAlertMock({
        alertError: alerts.error,
        alertNormal: alerts.normal,
        alertReloadNotice: (msg: string) => {
            alerts.normal(msg);
            actual.alertReloadNotice(msg);
        },
        reloadNotice: actual.reloadNotice,
        dismissReloadNotice: actual.dismissReloadNotice,
        refusedDrafts: actual.refusedDrafts,
        alertNormalWait: alerts.normalWait,
    });
});
vi.mock("src/lang", () => ({
    language: {
        resourceReloaded: "reloaded",
        resourceRestored: "restored",
        chatGenerating: "generating",
        serverJob: { lost: "job lost", endedAway: "ended away" },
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
        chatLoreOverrides: { title: "Overrides", unnamedEntry: "Unnamed entry", unnamedFolder: "Unnamed folder" },
        authorNote: "Author's note",
    },
    changeLanguage: vi.fn(),
}));
vi.mock("../../process/modules", async () => (await import("src/ts/tests/moduleParserMocks")).createModulesMock());
vi.mock("../../parser/parser.svelte", async () => (await import("src/ts/tests/moduleParserMocks")).createParserMock());
vi.mock("../../globalApi.svelte", async () => (await import("../../tests/globalApiMock")).createGlobalApiMock());

type Sync = typeof import("../resourceSync.svelte");
type ChatModule = typeof import("../chatStore.svelte");
type Bootstrap = typeof import("../../bootstrap");
type CharacterStore = typeof import("../characterStore.svelte");
type Selection = typeof import("../selection.svelte");
type Transport = typeof import("../../network/generationJobs");

const m = (id: string | undefined, data: string, role: "user" | "char" = "user") => ({ role, data, chatId: id }) as any;
const refK = { chaId: "c", chatId: "k" };
const B = { characterId: "c", chatId: "k", messageId: "b" };
/**
 * Boots the adapter, the chat module, and the transport the way `loadData` does: the server holds
 * the collections and a character `c` with chats `k` (messages a, b, c) and `j` (empty), guarded by
 * the generation lock; read with chats, seed, install the records (`installBootRecords`), select
 * `c`, start, and let the boot pass run.
 */
async function boot() {
    vi.resetModules();
    const fake = await StoreBackedServer.create({ lock: true });
    fake.set("presets", "main", [{ name: "p1" }]);
    fake.set("modules", "main", []);
    fake.set("plugins", "main", []);
    fake.set("pluginStorage", "main", {});
    // Chat `k` is bound to the stored records: a send runs on its binding.
    const firstId = (kind: string) => (fake.record(kind, "main")!.data as { id: string }[])[0].id;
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
                            modelPresetId: firstId("modelPresets"),
                            promptPresetId: firstId("presets"),
                            bindedPersona: firstId("personas"),
                            message: [m("a", "A", "char"), m("b", "B", "char"), m("c", "C")],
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
    server.current = fake;

    const sync: Sync = await import("../resourceSync.svelte");
    const chat: ChatModule = await import("../chatStore.svelte");
    const transport: Transport = await import("../../network/generationJobs");
    const bootstrap: Bootstrap = await import("../../bootstrap");
    const { characterList }: CharacterStore = await import("../characterStore.svelte");
    const selection: Selection = await import("../selection.svelte");

    const snapshot = await fake.readAllWithChats();
    sync.seedResources(snapshot);
    chat.seedChats(snapshot.chats ?? [], snapshot.chatOrders ?? []);
    // Installed as `loadData` installs it (the records).
    bootstrap.installBootRecords(snapshot);
    selection.selectCharacter("c");
    chat.initializeChats();
    fake.requests.length = 0;
    // Each boot's graph would register its page lifecycle listeners on the shared window and
    // document; they are kept off so an earlier test's graph never saves for this one.
    const adding = vi.spyOn(window, "addEventListener").mockImplementation(() => {});
    const addingDocument = vi.spyOn(document, "addEventListener").mockImplementation(() => {});
    adapters.start(sync);
    adding.mockRestore();
    addingDocument.mockRestore();
    await tick();
    await sync.flushResources();
    expect(fake.batchCount()).toBe(0);
    fake.requests.length = 0;
    const character = () => (characterList() as any[]).find((entry: any) => entry.chaId === "c");
    const mirrorChat = (id = "k") => character().chats.find((entry: any) => entry.id === id) as Chat | undefined;
    /** The feed's change set for chat `id` of `c`, at the revision the server store holds now (null: deleted). */
    /** Another tab's change of chat `id`, as the feed announces it (with the mark, unless it is a deletion). */
    const notify = (id: string) => {
        const record = fake.chat("c", id);
        return sync.noteRemoteChanges({
            resources: [],
            chats: [
                record
                    ? { characterId: "c", id, revision: record.revision, trashedAt: record.trashedAt }
                    : { characterId: "c", id, revision: null },
            ],
            chatOrders: [],
        });
    };
    return { fake, sync, chat, transport, character, mirrorChat, notify };
}

const adapters = createResourceSyncLifecycle();

beforeAll(() => warmMutationGraph(() => import("../../network/jobChannel")), 60_000);

beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    // `Date` too: the job-retry block compares `Date.now()` with its deadline.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.stubGlobal("location", { reload: vi.fn(), protocol: "http:", host: "test" });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(async () => {
    // The real reload notice store outlives a test's module graph.
    const { dismissReloadNotice, refusedDrafts } = await import("../../alert");
    dismissReloadNotice();
    refusedDrafts.clear();
    adapters.stopAll();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    server.current?.close();
});

const readsOf = (fake: StoreBackedServer) => fake.requests.filter((r) => r.path === "/api/resources/read").length;

describe("a chat another tab announced", () => {
    it("keeps a notice that arrives during an idle read: a later read reaches the final revision, then no more reads or writes", async () => {
        const { fake, mirrorChat, notify } = await boot();
        const held = { gate: null as null | (() => void), hold: false };
        const real = fake.fetch;
        server.current = Object.assign(Object.create(fake), {
            fetch: async (path: string, init?: RequestInit) => {
                const response = real(path, init); // snapshot taken synchronously
                if (path === "/api/resources/read" && held.hold) {
                    held.hold = false;
                    await new Promise<void>((resolve) => (held.gate = resolve));
                }
                return response;
            },
            close: () => fake.close(),
        });
        const r0 = fake.chat("c", "k")!.revision;
        // Another writer's job commits R1 and the feed announces it.
        fake.chatBatch([
            { characterId: "c", chatId: "k", baseRevision: r0, ops: [{ op: "setText", id: "c", text: "R1" } as any] },
        ]);
        held.hold = true;
        notify("k");
        await vi.advanceTimersByTimeAsync(600);
        expect(held.gate).not.toBeNull();
        const r1 = fake.chat("c", "k")!.revision;
        fake.chatBatch([
            { characterId: "c", chatId: "k", baseRevision: r1, ops: [{ op: "setText", id: "c", text: "R2" } as any] },
        ]);
        // A second commit and its notice arrive while the read (its answer is the R1 copy) is held.
        notify("k");
        held.gate!();
        await vi.advanceTimersByTimeAsync(0);
        await vi.advanceTimersByTimeAsync(1500);
        expect(mirrorChat()!.message.map((m) => m.data)).toEqual(["A", "B", "R2"]);
        const reads = readsOf(fake);
        await vi.advanceTimersByTimeAsync(5000);
        expect(readsOf(fake)).toBe(reads);
        expect(fake.batchCount()).toBe(0);
    });

    it("does not read or poll a chat whose work is blocked by a job until the block expires, then saves and reads it", async () => {
        const { fake, sync, chat, mirrorChat, notify } = await boot();
        fake.lock!.addToken("T");
        fake.lock!.acquire(B, { jobId: "J", generationId: "g1", token: "T" });
        // The edit of the locked message is dropped; the edit of another message in the same group is
        // the work the job blocks.
        chat.setMessageText(refK, "b", "edited");
        chat.setMessageText(refK, "a", "mine");
        // The refusal names the chat whose work waits.
        await expect(sync.flushResources()).rejects.toMatchObject({
            message: expect.stringMatching(/still being generated/),
            chats: [refK],
        });
        const reads = readsOf(fake);
        const timeouts = vi.spyOn(globalThis, "setTimeout");
        const clears = vi.spyOn(globalThis, "clearTimeout");
        const r0 = fake.chat("c", "k")!.revision;
        fake.store.applyChanges(
            {
                chats: [
                    { characterId: "c", chatId: "k", baseRevision: r0, ops: [{ op: "setText", id: "c", text: "R1" }] },
                ],
            } as any,
            { jobToken: "T" } as any,
        );
        for (let i = 0; i < 4; i += 1) {
            notify("k");
            await vi.advanceTimersByTimeAsync(1000);
        }
        expect(readsOf(fake)).toBe(reads);
        // Short timers that were not cancelled (each notice's `schedule(50)` replaces the chat work
        // listener's `schedule(500)` before it fires): at most one cycle per notice, no polling. The
        // chat module's trim after a cycle (`scheduleTrim`) is not a save timer: it reads nothing, so
        // it is told apart by its callback and left out of the count.
        const cleared = new Set(clears.mock.calls.map(([handle]) => handle));
        const isTrim = (callback: unknown) => String(callback).includes("trimLoadedChats");
        const short = timeouts.mock.calls.filter(
            ([callback, d], i) =>
                typeof d === "number" && d <= 500 && !isTrim(callback) && !cleared.has(timeouts.mock.results[i]?.value),
        ).length;
        expect(short).toBeLessThanOrEqual(4);
        fake.lock!.endJob("T");
        await vi.advanceTimersByTimeAsync(3000);
        // The retry carries the other edit; the stale acknowledgement's read brings the chat whole
        // (the job's reply stands, the dropped edit is gone from the mirror).
        expect(fake.texts("c", "k")).toEqual(["mine", "B", "R1"]);
        expect(mirrorChat()!.message.map((m) => m.data)).toEqual(["mine", "B", "R1"]);
        const after = readsOf(fake);
        await vi.advanceTimersByTimeAsync(5000);
        expect(readsOf(fake)).toBe(after);
    });

    it("does not read a chat a server job of this tab streams into; reads it after the job ends, keeping the stored final", async () => {
        const { fake, chat, mirrorChat, notify } = await boot();
        chat.applyServerGeneration(refK, { jobId: "J", messageId: "c", generationId: "cg", text: "so far", seq: 0 });
        await vi.advanceTimersByTimeAsync(1000);
        const r0 = fake.chat("c", "k")!.revision;
        fake.chatBatch([
            { characterId: "c", chatId: "k", baseRevision: r0, ops: [{ op: "setText", id: "a", text: "A2" } as any] },
        ]);
        const reads = readsOf(fake);
        notify("k");
        await vi.advanceTimersByTimeAsync(3000);
        expect(readsOf(fake) - reads).toBe(0);
        // The job stores its final reply, then ends.
        fake.chatBatch([
            {
                characterId: "c",
                chatId: "k",
                baseRevision: fake.chat("c", "k")!.revision,
                ops: [{ op: "setText", id: "c", text: "final" } as any],
            },
        ]);
        chat.endServerJob("J");
        await vi.advanceTimersByTimeAsync(3000);
        expect(fake.texts("c", "k")).toEqual(["A2", "B", "final"]);
        expect(mirrorChat()!.message.map((m) => m.data)).toEqual(["A2", "B", "final"]);
    });

    it("ignores a notice of an unknown chat and owns no job", async () => {
        const { fake, transport, notify } = await boot();
        const reads = readsOf(fake);
        notify("missing");
        await vi.advanceTimersByTimeAsync(3000);
        expect(readsOf(fake)).toBe(reads);
        expect(fake.batchCount()).toBe(0);
        expect(transport.savedGenerationJobIds()).toEqual([]);
    });

    it("removes a chat the server deleted", async () => {
        const { fake, character, notify } = await boot();
        fake.deleteChatForever("c", "j");
        notify("j");
        await vi.advanceTimersByTimeAsync(3000);
        expect(character().chats.map((c: any) => c.id)).toEqual(["k"]);
    });

    it("saves this tab's pending edit before reading the announced chat: both changes kept, no discard", async () => {
        const { fake, sync, chat, mirrorChat, notify } = await boot();
        const r0 = fake.chat("c", "k")!.revision;
        fake.chatBatch([
            { characterId: "c", chatId: "k", baseRevision: r0, ops: [{ op: "setText", id: "c", text: "R1" } as any] },
        ]);
        chat.setMessageText(refK, "a", "local");
        notify("k");
        await vi.advanceTimersByTimeAsync(3000);
        expect(fake.texts("c", "k")).toEqual(["local", "B", "R1"]);
        expect(mirrorChat()!.message.map((m) => m.data)).toEqual(["local", "B", "R1"]);
        expect(alerts.normal).not.toHaveBeenCalled();
        expect(chat.hasUnsavedChatWork()).toBe(false);
        expect(await sync.flushResources()).toEqual({ discarded: [], refused: [] });
    });
});

describe("a send while another tab's job holds the chat", () => {
    it("refuses pending locked work through the typed error with one notice per send, posts no job, and keeps the work", async () => {
        const { fake, sync, chat, character } = await boot();
        const commands = await import("../../process/serverCommands");
        fake.lock!.addToken("T");
        fake.lock!.acquire(B, { jobId: "J", generationId: "g1", token: "T" });
        // The edit of the locked message is dropped with the reload notice; the edit of another message
        // in the group is the pending work the job blocks.
        chat.setMessageText(refK, "b", "edited");
        chat.setMessageText(refK, "a", "mine");
        const first = await commands.runServerJob(refK, {
            kind: "send",
            label: "send",
            context: { input: "x" },
        } as any);
        // The flush's conflict recovery showed the notice: the send does not show a second one.
        expect(first.outcome).toBe("refused");
        expect(alerts.normal.mock.calls).toEqual([["generating"], ["reloaded"]]);
        expect(alerts.error).not.toHaveBeenCalled();
        // The work is blocked now and the flush refuses at once: the send shows the notice itself,
        // never the wrapped save error.
        const second = await commands.runServerJob(refK, {
            kind: "send",
            label: "send",
            context: { input: "x" },
        } as any);
        expect(second.outcome).toBe("refused");
        expect(alerts.error.mock.calls).toEqual([["generating"]]);
        // Two sends sharing one refused flush: each explicit send gets its notice.
        const [c1, c2] = await Promise.all([
            commands.runServerJob(refK, { kind: "send", label: "send", context: { input: "x" } } as any),
            commands.runServerJob(refK, { kind: "send", label: "send", context: { input: "x" } } as any),
        ]);
        expect([c1.outcome, c2.outcome]).toEqual(["refused", "refused"]);
        expect(alerts.error).toHaveBeenCalledTimes(3);
        expect(fake.requests.filter((r) => r.path.includes("generation") || r.path.includes("jobs"))).toEqual([]);
        expect(chat.hasUnsavedChatWork()).toBe(true);
        expect(fake.texts("c", "k")).toEqual(["A", "B", "C"]);
    });
});

describe("a send on a clean tab", () => {
    it("uploads no character record before the job is created: a send writes no character field", async () => {
        const { fake, character } = await boot();
        const commands = await import("../../process/serverCommands");
        const before = fake.record("characters", "c")!;
        expect(before.data.lastInteraction).toBeUndefined();
        // The store-backed server has no job route: the create fails after the flush, which is the
        // request this case is about.
        const result = await commands
            .runServerJob(refK, { kind: "send", label: "send", context: { input: "x" } } as any)
            .catch(() => null);
        expect(result?.outcome).not.toBe("started");
        expect(fake.requests.filter((r) => r.method === "POST" && r.path === "/api/generations")).toHaveLength(1);
        expect(fake.batchCount()).toBe(0);
        expect(fake.record("characters", "c")).toEqual(before);
        expect(fake.requests.filter((r) => r.path === "/api/resources/batch")).toEqual([]);
    });
});

// The job's socket never opens (the device came back after the server collected the job, or the
// server is out of reach): every attach closes at once, and the status reads decide.
describe("a lost or gone follow of this tab's job", () => {
    let removeResumeListeners: (() => void) | undefined;
    afterEach(() => {
        removeResumeListeners?.();
        removeResumeListeners = undefined;
    });

    class ClosedSocket {
        static readonly CONNECTING = 0;
        static readonly OPEN = 1;
        static readonly CLOSING = 2;
        static readonly CLOSED = 3;
        readyState = ClosedSocket.CLOSED;
        onopen: (() => void) | null = null;
        onmessage: ((event: { data: string }) => void) | null = null;
        onerror: (() => void) | null = null;
        onclose: ((event: { code: number }) => void) | null = null;
        constructor(readonly url: string) {
            queueMicrotask(() => this.onclose?.({ code: 1006 }));
        }
        send() {}
        close() {}
    }
    /** The attaches' waits (1, 2, 4, 8 s) and every deadline on the way. */
    const RETRIES_MS = 20_000;

    /** Boots with the job's reply written on the server while this tab still holds the chat as it was. */
    async function bootBehind() {
        const booted = await boot();
        removeResumeListeners = captureResumeListeners();
        vi.stubGlobal("WebSocket", ClosedSocket);
        const commands = await import("../../process/serverCommands");
        const chatStatus = await import("../../process/chatStatus.svelte");
        const { alertToast } = await import("../../alert");
        const r0 = booted.fake.chat("c", "k")!.revision;
        booted.fake.chatBatch([
            {
                characterId: "c",
                chatId: "k",
                baseRevision: r0,
                ops: [{ op: "setText", id: "c", text: "reply" } as any],
            },
        ]);
        expect(booted.mirrorChat()!.message.map((m) => m.data)).toEqual(["A", "B", "C"]);
        return { ...booted, commands, chatStatus, alertToast };
    }

    /** The chat shows the server's copy, is not known to be behind, and nothing holds its controls. */
    function expectCurrent(booted: Awaited<ReturnType<typeof bootBehind>>) {
        const { chat, chatStatus, commands, mirrorChat } = booted;
        expect(mirrorChat()!.message.map((m) => m.data)).toEqual(["A", "B", "reply"]);
        expect(chat.isChatBehind(refK)).toBe(false);
        expect(chat.isChatGenerating(refK)).toBe(false);
        expect(chat.lockedChatKeys()).toEqual(new Set());
        expect(chatStatus.isChatBusy(refK)).toBe(false);
        expect(get(commands.followedJobs).size).toBe(0);
        expect(chat.hasUnsavedChatWork()).toBe(false);
    }

    it("reads the chat again after a follow the server stayed out of reach for (lost), with the lost alert, although the job held no lock in it", async () => {
        const booted = await bootBehind();
        const { fake, commands, alertToast } = booted;
        fake.failNext = { status: 0, times: 5, match: (path) => path.startsWith("/api/generations/") };
        const end = commands.followJobToEnd("job-1", refK);
        await vi.advanceTimersByTimeAsync(RETRIES_MS);
        expect(await end).toBe("lost");
        expect(fake.requests.filter((r) => r.path.startsWith("/api/generations/"))).toHaveLength(5);
        expect(alerts.error.mock.calls).toEqual([["job lost"]]);
        expect(alertToast).not.toHaveBeenCalled();
        expectCurrent(booted);
        expect(fake.requests.filter((r) => r.path === "/api/resources/read")).toHaveLength(1);
        expect(alerts.normal).not.toHaveBeenCalled();
    });

    it("reads the chat again after a follow of a job the server no longer knows (gone), then shows the `endedAway` toast and no lost alert", async () => {
        const booted = await bootBehind();
        const { fake, commands, alertToast } = booted;
        fake.failNext = { status: 404, times: 1, match: (path) => path.startsWith("/api/generations/") };
        const end = commands.followJobToEnd("job-2", refK);
        await vi.advanceTimersByTimeAsync(RETRIES_MS);
        expect(await end).toBe("lost");
        expect(fake.requests.filter((r) => r.path.startsWith("/api/generations/"))).toHaveLength(1);
        expect(alerts.error).not.toHaveBeenCalled();
        expect(alertToast).toHaveBeenCalledTimes(1);
        expect(alertToast).toHaveBeenCalledWith("ended away");
        expectCurrent(booted);
        expect(alerts.normal).not.toHaveBeenCalled();
    });
});

describe("the reload notice", () => {
    it("reaches the user for a discard episode after the notice was dismissed, and stays through one while it is shown", async () => {
        const { fake, sync, character } = await boot();
        const { reloadNotice, dismissReloadNotice } = await import("../../alert");
        /** Another tab renames the character while this tab renames it too: this tab's edit is discarded. */
        const episode = async (n: number) => {
            fake.set("characters", "c", { chaId: "c", name: `remote ${n}` });
            character().name = `local ${n}`;
            const { discarded } = await sync.flushResources();
            expect(discarded).toEqual(["characters/c"]);
            expect(character().name).toBe(`remote ${n}`);
        };
        await episode(1);
        expect(get(reloadNotice)).toBe("reloaded");
        // A second episode while it is on screen keeps the one notice.
        await vi.advanceTimersByTimeAsync(1000);
        await episode(2);
        expect(get(reloadNotice)).toBe("reloaded");
        dismissReloadNotice();
        expect(get(reloadNotice)).toBeNull();
        // 3 s after the first: no timer latch keeps the next episode silent.
        await vi.advanceTimersByTimeAsync(2000);
        await episode(3);
        expect(get(reloadNotice)).toBe("reloaded");
    });

    it("shows nothing for a deferred reload that replaced no chat (a new job locked it during the read), and shows the notice when the reload replaces it", async () => {
        const { fake, chat, mirrorChat } = await boot();
        const { reloadNotice } = await import("../../alert");
        // A job of this tab streams into `k`; another tab edits `b`, and this tab removes `a` and `b`
        // (a bulk removal needs the current revision): the removal conflicts and the chat's reload
        // waits for the job. (An edit of a message the other tab removed would be acknowledged as
        // `missing` instead, with no reload.)
        chat.applyServerGeneration(refK, { jobId: "J", messageId: "c", generationId: "cg", text: "so far", seq: 0 });
        fake.chatBatch([
            {
                characterId: "c",
                chatId: "k",
                baseRevision: fake.chat("c", "k")!.revision,
                ops: [{ op: "setText", id: "b", text: "remote" } as any],
            },
        ]);
        chat.removeMessages(refK, ["a", "b"]);
        await vi.advanceTimersByTimeAsync(3000);
        expect(fake.batchCount()).toBe(1);
        expect(mirrorChat()!.message.map((m) => m.chatId)).toEqual(["c"]);
        expect(get(reloadNotice)).toBeNull();
        // The job ends; while the deferred chat's read is answered, a new job of this tab locks it.
        let lockDuringRead = true;
        const reads: unknown[] = [];
        server.current = {
            fetch: async (path: string, init?: RequestInit) => {
                const response = await fake.fetch(path, init);
                const body = fake.requests.at(-1)?.body;
                if (path === "/api/resources/read" && body?.chats) {
                    reads.push(body.chats);
                    if (lockDuringRead) {
                        lockDuringRead = false;
                        chat.applyServerGeneration(refK, {
                            jobId: "J2",
                            messageId: "c",
                            generationId: "cg2",
                            text: "again",
                            seq: 0,
                        });
                    }
                }
                return response;
            },
            close: () => fake.close(),
        };
        chat.endServerJob("J");
        await vi.advanceTimersByTimeAsync(3000);
        expect(reads).toEqual([[{ characterId: "c", id: "k" }]]);
        expect(mirrorChat()!.message.map((m) => m.chatId)).toEqual(["c"]);
        expect(get(reloadNotice)).toBeNull();
        // The second job ends: the reload replaces the chat, discarding the removal, with the notice.
        chat.endServerJob("J2");
        await vi.advanceTimersByTimeAsync(3000);
        expect(reads).toHaveLength(2);
        expect(mirrorChat()!.message.map((m) => m.data)).toEqual(["A", "remote", "C"]);
        expect(get(reloadNotice)).toBe("Not saved in K:\n- Message deletion");
    });

    /** Another device saves chat `k`'s message `b`; this tab, which has not received it, saves `text` there. */
    async function refuseEdit({ fake, sync, chat }: Awaited<ReturnType<typeof boot>>, text: string) {
        fake.chatBatch([
            {
                characterId: "c",
                chatId: "k",
                baseRevision: fake.chat("c", "k")!.revision,
                ops: [{ op: "setText", id: "b", text: `Theirs, not ${text}` } as any],
            },
        ]);
        chat.setMessageText(refK, "b", text);
        expect((await sync.flushResources()).discarded).toEqual(["chats/c/k"]);
        expect(fake.texts("c", "k")).toEqual(["A", `Theirs, not ${text}`, "C"]);
    }

    /** Boots in a browser that keeps recovered changes. */
    async function bootWithJournal() {
        vi.stubGlobal("indexedDB", new IDBFactory());
        vi.stubGlobal("IDBKeyRange", IDBKeyRange);
        vi.spyOn(navigator, "locks", "get").mockReturnValue(createFakeLockManager());
        const booted = await boot();
        const journal = (await import("../draftJournal")).pageDraftJournal();
        expect(await journal.start()).toBe(true);
        return { booted, journal };
    }

    it("names the chat and the refused message edit in the notice of its recovered change alone", async () => {
        const { booted, journal } = await bootWithJournal();
        const { refusedDrafts } = await import("../../alert");
        try {
            await refuseEdit(booted, "Mine");
            const refused = [...refusedDrafts];
            expect(refused).toEqual([[expect.any(String), { chat: "K", changes: ["Message text"] }]]);
            // A read waits for the write before it, so the draft's own write starts on the timer below.
            await journal.listDrafts();
            await vi.advanceTimersByTimeAsync(500);
            const [draft] = await journal.listDrafts();
            expect(draft).toMatchObject({
                id: refused[0][0],
                target: "c\0k",
                layers: { resend: { value: { ops: [{ op: "setText", id: "b", text: "Mine" }] } } },
            });
            expect([...refusedDrafts]).toEqual(refused);
            expect(alerts.normal).not.toHaveBeenCalled();
        } finally {
            booted.sync.stopResourceSync();
            await journal.close();
        }
    });

    it.each([47, 49])("keeps a change refused after %i hours without the server for two days", async (hours) => {
        const { booted, journal } = await bootWithJournal();
        const HOUR = 60 * 60 * 1000;
        const listed = async () => {
            const drafts = (await journal.listDrafts()) as any[];
            return drafts.map((draft) => draft.layers.resend.value.ops.map((op: any) => op.text));
        };
        try {
            booted.fake.failNext = { status: 0, times: 100 };
            booted.chat.setMessageText(refK, "b", "Mine");
            await vi.advanceTimersByTimeAsync(1000);
            expect((await journal.readOwn()).map((row) => row.target)).toEqual(["c\0k"]);
            // The page sleeps away from its server: the clock goes on without its timers.
            vi.setSystemTime(Date.now() + hours * HOUR);
            booted.fake.failNext = null;
            await refuseEdit(booted, "Mine");
            // As above: the draft's own write starts on the timer.
            await listed();
            await vi.advanceTimersByTimeAsync(500);
            const { refusedDrafts } = await import("../../alert");
            expect([...refusedDrafts.values()]).toEqual([{ chat: "K", changes: ["Message text"] }]);
            expect(await listed()).toEqual([["Mine"]]);
            vi.setSystemTime(Date.now() + 47 * HOUR);
            expect(await listed(), "a day and 23 hours later").toEqual([["Mine"]]);
        } finally {
            booted.sync.stopResourceSync();
            await journal.close();
        }
    });

    const LONG = "S".repeat(2000);
    const lore = (id: string, content: string) => ({ id, comment: id, content, key: "", mode: "normal" });
    /** Fields of the chat that are saved whole: what did not change is long enough to fill a notice. */
    const wholeFields: Record<string, (text: string) => Record<string, unknown>> = {
        "a memory edit": (text) => ({
            hypaV3Data: { summaries: [LONG, text].map((text) => ({ text, chatMemos: ["a"], isImportant: false })) },
        }),
        "a lorebook edit": (text) => ({ localLore: [lore("long", LONG), lore("edited", text)] }),
        "an override edit": (text) => ({
            loreOverrides: [lore("long", LONG), lore("edited", text)].map((entry) => ({ entry, off: false })),
        }),
    };

    it.each([
        ["a message edit", "Message text"],
        ["a memory edit", "HypaV3 memory"],
        ["a lorebook edit", "Chat lorebook: edited"],
        ["an override edit", "Overrides: edited"],
    ])(
        "carries the text of %s once, in the one notice, when the browser has no room for the recovered change",
        async (kind, title) => {
            const { booted, journal } = await bootWithJournal();
            const { refusedDrafts } = await import("../../alert");
            const { chat, fake, sync } = booted;
            const field = wholeFields[kind];
            try {
                if (field) chat.setChatMeta(refK, field("Old") as never);
                expect((await sync.flushResources()).discarded).toEqual([]);
                vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(() => {
                    throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
                });
                if (!field) await refuseEdit(booted, "Mine");
                else {
                    const baseRevision = fake.chat("c", "k")!.revision;
                    const ops = [{ op: "meta", set: field("Theirs") } as any];
                    fake.chatBatch([{ characterId: "c", chatId: "k", baseRevision, ops }]);
                    chat.setChatMeta(refK, field("Mine") as never);
                    expect((await sync.flushResources()).discarded).toEqual(["chats/c/k"]);
                }
                expect([...refusedDrafts.values()]).toEqual([{ chat: "K", changes: [title] }]);
                // The first write of the draft fails, and so do its retries.
                for (const ms of [500, 1000, 2000]) {
                    await vi.advanceTimersByTimeAsync(ms);
                    expect(await journal.listDrafts()).toEqual([]);
                }
                expect(refusedDrafts.size).toBe(0);
                expect(alerts.normal.mock.calls).toEqual([[`Not saved in K:\n- ${title}\n\nCopy it now:\nMine`]]);
            } finally {
                sync.stopResourceSync();
                await journal.close();
            }
        },
    );

    it.each(["is continuing", "has continued"])(
        "names the reply that Undo Reroll was to bring back when another device %s the shown one",
        async (state) => {
            const { booted, journal } = await bootWithJournal();
            const { chat, fake, sync } = booted;
            try {
                const paid = (totalUsd: number) => ({
                    cost: { totalUsd, inputUsd: 0, cacheReadUsd: 0, outputUsd: 0, pricingSource: "provider" as const },
                });
                const store = (ops: any[]) => {
                    const { revision } = fake.chat("c", "k")!;
                    fake.chatBatch([{ characterId: "c", chatId: "k", baseRevision: revision, ops }]);
                };
                const reply = (id: string, data: string, usd: number) => ({
                    ...m(id, data, "char"),
                    generationInfo: paid(usd),
                    scriptstateCheckpoint: { before: {}, after: { $last: id } },
                });
                const second = { ...reply("r2", "Second", 2), discarded: paid(1) };
                store([
                    { op: "append", messages: [second], anchor: { end: true } },
                    { op: "meta", merge: { scriptstate: { $last: "r2" } } },
                ]);
                const { revision, data } = fake.chat("c", "k")!;
                chat.hydrateChat({ characterId: "c", id: "k", revision, data });
                const { createRerollHistory } = await import("../../process/rerollHistory");
                const history = createRerollHistory();
                history.record(refK, "c", [reply("r1", `She looked up.\n\n${"And up. ".repeat(9)}`, 1)]);
                history.record(refK, "c", [second]);
                if (state === "is continuing") {
                    fake.lock!.addToken("T");
                    fake.lock!.acquire({ ...B, messageId: "r2" }, { jobId: "J", generationId: "g1", token: "T" });
                } else {
                    store([{ op: "setText", id: "r2", text: "Second, longer" }]);
                }
                expect(history.back(refK)).toBe(true);
                // Written into the op that puts the variables of the first reply back.
                chat.setChatMeta(refK, { note: "My note" });
                expect((await sync.flushResources()).discarded).toEqual(["chats/c/k"]);
                expect(alerts.normal.mock.calls.map(([text]) => text).filter((text) => text !== "generating")).toEqual(
                    [],
                );
                expect([...(await import("../../alert")).refusedDrafts.values()]).toEqual([
                    {
                        chat: "K",
                        changes: ["Reply brought back: She looked up. And up. And up. And up. A…", "Author's note"],
                    },
                ]);
                await vi.advanceTimersByTimeAsync(3000);
                expect(fake.texts("c", "k").slice(3)).toEqual([
                    state === "is continuing" ? "Second" : "Second, longer",
                ]);
                expect(fake.chat("c", "k")!.data.scriptstate).toEqual({ $last: "r2" });
                const [draft] = await journal.listDrafts();
                expect(draft).toMatchObject({
                    target: "c\0k",
                    layers: {
                        resend: {
                            value: {
                                ops: [
                                    { op: "remove" },
                                    { op: "append", messages: [{ chatId: "r1" }] },
                                    { op: "meta", set: { note: "My note" }, merge: { scriptstate: { $last: "r1" } } },
                                ],
                            },
                        },
                    },
                });
            } finally {
                sync.stopResourceSync();
                await journal.close();
            }
        },
    );

    it("carries the refused text, at most 2,000 characters, in a browser that keeps no recovered changes", async () => {
        const booted = await boot();
        await refuseEdit(booted, "Mine");
        await refuseEdit(booted, "M".repeat(2001));
        expect(alerts.normal.mock.calls).toEqual([
            ["Not saved in K:\n- Message text\n\nCopy it now:\nMine"],
            [`Not saved in K:\n- Message text\n\nCopy it now:\n${"M".repeat(2000)}…`],
        ]);
    });

    it("carries the text typed into an override that ends up off, but not the character's own text", async () => {
        const { fake, sync, chat, character } = await boot();
        const [typed, plain] = [lore("typed", "Original one"), lore("plain", "Original two")];
        character().globalLore = [typed, plain];
        const baseRevision = fake.chat("c", "k")!.revision;
        const theirs = [{ entry: { ...typed, content: "Theirs" }, off: false }];
        const ops = [{ op: "meta", set: { loreOverrides: theirs } } as any];
        fake.chatBatch([{ characterId: "c", chatId: "k", baseRevision, ops }]);
        const mine = [
            { entry: { ...typed, content: "Mine" }, off: true },
            { entry: plain, off: true },
        ];
        chat.setChatMeta(refK, { loreOverrides: mine } as never);
        expect((await sync.flushResources()).discarded).toEqual(["chats/c/k"]);
        expect(alerts.normal.mock.calls).toEqual([
            ["Not saved in K:\n- Overrides: typed, plain\n\nCopy it now:\nMine"],
        ]);
    });

    it("carries the text typed into a message that another tab deleted", async () => {
        const { fake, sync, chat } = await boot();
        const baseRevision = fake.chat("c", "k")!.revision;
        fake.chatBatch([{ characterId: "c", chatId: "k", baseRevision, ops: [{ op: "remove", ids: ["b"] }] }]);
        chat.setMessageText(refK, "b", "Mine");
        chat.setChatMeta(refK, { note: "Saved" });
        expect((await sync.flushResources()).discarded).toEqual([]);
        expect(fake.chat("c", "k")!.data.note).toBe("Saved");
        expect(alerts.normal.mock.calls).toEqual([["Not saved in K:\n- Message text\n\nCopy it now:\nMine"]]);
    });
});
