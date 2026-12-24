import { expectNoChatWork } from "./expectNoChatWork";
import { afterEach, beforeAll, expect, it, onTestFinished, vi } from "vitest";
import type { PluginUninstallResult } from "../../../../shared/pluginUninstall.ts";
import { parseRevisionToken } from "../../../../shared/resources.ts";
import { deferred } from "./fakeResourceServer";
import { advanceUntil, settleFlush } from "./flushRetry";
import {
    bootMutations,
    mutationSync,
    m,
    refJ,
    refK,
    SAVE_DEBOUNCE_MS,
    warmMutationGraph,
} from "./mutationStoresHarness";
import type { StoreBackedServer } from "./storeBackedServer";

const authFetch = vi.hoisted(() => vi.fn<typeof import("../serverAuth").authFetch>());
vi.mock("../serverAuth", async () => (await import("./serverAuthMock")).createServerAuthMock({ authFetch }));
vi.mock("../../alert", async () => (await import("../../tests/alertMock")).createAlertMock());

const batchPath = "/api/resources/batch";
let server: StoreBackedServer | undefined;

beforeAll(() => warmMutationGraph(), 60_000);

afterEach(() => {
    mutationSync.stopAll();
    server?.close();
    server = undefined;
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    authFetch.mockReset();
});

async function boot() {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    const batch = vi.fn<(init: RequestInit) => Promise<Response>>();
    const harness = await bootMutations((fake) => {
        server = fake;
        batch.mockImplementation((init) => fake.fetch(batchPath, init));
        authFetch.mockImplementation((path, init = {}, options) => {
            options?.beforeDispatch?.();
            return path === batchPath ? batch(init) : fake.fetch(path, init);
        });
    });
    batch.mockClear();
    return { ...harness, batch };
}

function unanswered(signal?: AbortSignal | null): Promise<never> {
    return new Promise((_, reject) => {
        signal?.throwIfAborted();
        signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
}

function baseAllowance(init: RequestInit) {
    return 45_000 + (1000 * Buffer.byteLength(String(init.body))) / (32 * 1024);
}

async function expectBaseDeadline(init: RequestInit) {
    await vi.advanceTimersByTimeAsync(Math.floor(baseAllowance(init)) - 1);
    expect(init.signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(init.signal?.aborted).toBe(true);
}

// Only a completed transfer can pass its JSON to the store. The production deadline drives the abort.
async function transfer(ms: number, signal?: AbortSignal | null) {
    let timer: ReturnType<typeof setTimeout>;
    try {
        await Promise.race([
            new Promise<void>((resolve) => {
                timer = setTimeout(resolve, ms);
            }),
            unanswered(signal),
        ]);
    } finally {
        clearTimeout(timer);
    }
}

it("extends slow conflict readbacks so the merged record and the rest of its batch can save", async () => {
    const { fake, settings, sync, chat } = await boot();
    const dispatch = authFetch.getMockImplementation()!;
    const reads: AbortSignal[] = [];
    authFetch.mockImplementation(async (...args) => {
        const [path, init] = args;
        if (path === "/api/resources/read") {
            const request = JSON.parse(String(init?.body));
            // A disappeared chat also queues an independent character and chat-list refresh.
            if (request.refs?.[0]?.kind === "ui" || request.chats?.[0]?.id === "j") {
                reads.push(init!.signal!);
                await transfer(21_000, init!.signal);
            }
        }
        return dispatch(...args);
    });
    const ui = fake.record("ui", "main")!.data;
    const remoteLanguage = ui.language === "en" ? "ko" : "en";
    fake.set("ui", "main", { ...ui, language: remoteLanguage });
    settings.ui.theme = "new theme";
    settings.providers.loreBookToken = 4321;
    await expect(settleFlush(sync.flushResources())).resolves.toEqual({ discarded: [], refused: [] });
    expect(reads.map((signal) => signal.aborted)).toEqual([true, false]);
    expect(fake.record("ui", "main")!.data).toMatchObject({ theme: "new theme", language: remoteLanguage });
    expect(fake.record("providers", "main")!.data.loreBookToken).toBe(4321);

    // A later chat conflict starts at the normal deadline again and keeps its work through a timeout.
    reads.length = 0;
    fake.deleteChatForever("c", "j");
    chat.setChatMeta(refJ, { note: "edited on a deleted chat" });
    await expect(settleFlush(sync.flushResources())).resolves.toMatchObject({ discarded: ["chats/c/j"] });
    expect(reads.map((signal) => signal.aborted)).toEqual([true, false]);
    expectNoChatWork(chat);
});

it("caps the allowance when a conflict read repeatedly stalls", async () => {
    const { fake, settings, sync } = await boot();
    const dispatch = authFetch.getMockImplementation()!;
    const elapsed: number[] = [];
    authFetch.mockImplementation(async (...args) => {
        const [path, init] = args;
        if (path === "/api/resources/read" && elapsed.length < 5) {
            const started = Date.now();
            try {
                await unanswered(init!.signal);
            } finally {
                elapsed.push(Date.now() - started);
            }
        }
        return dispatch(...args);
    });
    const ui = fake.record("ui", "main")!.data;
    fake.set("ui", "main", { ...ui, didFirstSetup: !ui.didFirstSetup });
    settings.ui.theme = "after the stall";
    await settleFlush(sync.flushResources());
    expect(elapsed).toEqual([20_000, 40_000, 80_000, 160_000, 160_000]);
    expect(fake.record("ui", "main")!.data.theme).toBe("after the stall");
});

it("shows an unconfirmed save at 15 seconds after dispatch until the batch answers", async () => {
    const { fake, settings, sync } = await boot();
    fake.holdNextBatchResponse = true;
    settings.ui.theme = "waiting for acknowledgement";
    const flushing = sync.flushResources();
    await vi.advanceTimersByTimeAsync(0);

    const release = fake.releaseBatchResponse;
    expect(release).toBeTypeOf("function");
    try {
        await vi.advanceTimersByTimeAsync(14_999);
        expect(sync.unconfirmedSave.state).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        expect(sync.unconfirmedSave.state).toBe(true);
    } finally {
        release?.();
        await flushing;
    }
    expect(sync.unconfirmedSave.state).toBe(false);
});

it("keeps the unconfirmed save warning off while signing takes more than 15 seconds", async () => {
    const { batch, settings, sync } = await boot();
    const dispatch = authFetch.getMockImplementation()!;
    let finishSigning!: () => void;
    const signing = new Promise<void>((resolve) => (finishSigning = resolve));
    authFetch.mockImplementationOnce(async (...args) => {
        await signing;
        return dispatch(...args);
    });
    settings.ui.theme = "waiting for signing";
    const flushing = sync.flushResources();

    try {
        await vi.advanceTimersByTimeAsync(16_000);
        expect(batch).not.toHaveBeenCalled();
        expect(sync.unconfirmedSave.state).toBe(false);
    } finally {
        finishSigning();
        await flushing;
    }
    expect(batch).toHaveBeenCalledOnce();
});

it("keeps a lost reorder unconfirmed through empty cycles and unrelated saves until its resend is acknowledged", async () => {
    const { fake, chat, settings, sync } = await boot();
    fake.failNext = { status: 503, times: 1, match: (path) => path === batchPath };
    chat.reorderChats("c", ["j", "k"]);
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    expect(fake.batchCount()).toBe(1);
    expect(sync.unconfirmedSave.state, "after the 503 answer").toBe(true);

    const dispatch = authFetch.getMockImplementation()!;
    const listRead = vi.fn(dispatch);
    let releaseList!: () => void;
    const heldList = new Promise<void>((resolve) => (releaseList = resolve));
    authFetch.mockImplementation(async (...args) => {
        const [path, init] = args;
        if (path === "/api/resources/read" && JSON.parse(String(init?.body)).chatSummaryCollections?.includes("c")) {
            const response = await listRead(...args);
            await heldList;
            return response;
        }
        return dispatch(...args);
    });
    chat.requestChatListRefresh("c");
    try {
        // The reorder waits on the list read while the normal cycle runs as the tab is hidden.
        const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
        document.dispatchEvent(new Event("visibilitychange"));
        visibility.mockRestore();
        await vi.advanceTimersByTimeAsync(0);
        expect(listRead).toHaveBeenCalledOnce();
        expect(fake.batchCount()).toBe(1);
        expect(sync.unconfirmedSave.state, "after the empty cycle").toBe(true);

        settings.ui.theme = "independent save";
        await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
        expect(fake.batchCount()).toBe(2);
        expect(fake.record("ui", "main")!.data.theme).toBe("independent save");
        expect(fake.order("c")!.ids).toEqual(["k", "j"]);
        expect(sync.unconfirmedSave.state, "after the unrelated save").toBe(true);
    } finally {
        releaseList();
        await vi.advanceTimersByTimeAsync(0);
    }

    await expect(settleFlush(sync.flushResources())).resolves.toEqual({ discarded: [], refused: [] });
    expect(fake.order("c")!.ids).toEqual(["j", "k"]);
    expect(fake.batchCount()).toBe(3);
    expect(sync.unconfirmedSave.state).toBe(false);
});

it("clears a lost reorder warning once the resend is quarantined", async () => {
    const { fake, chat, sync } = await boot();
    fake.failNext = { status: 503, times: 1, match: (path) => path === batchPath };
    chat.reorderChats("c", ["j", "k"]);
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    expect(sync.unconfirmedSave.state).toBe(true);

    fake.failNext = { status: 400, times: 1, match: (path) => path === batchPath };
    await expect(settleFlush(sync.flushResources())).resolves.toEqual({ discarded: [], refused: ["chats/c"] });
    expect(fake.batchCount()).toBe(2);
    expect(sync.unconfirmedSave.state, "after the reorder was quarantined").toBe(false);
});

it.each(["before", "after"] as const)(
    "saves a later chat edit when the held batch reaches the store %s the resend",
    async (order) => {
        const { fake, chat, settings, batch } = await boot();
        const revision = () => parseRevisionToken(fake.record("ui", "main")!.revision)!.revision;
        const initialRevision = revision();
        if (order === "before") fake.holdNextBatchResponse = true;
        else fake.holdNextBatch = true;
        let original!: Promise<Response>;
        batch.mockImplementationOnce((init) => {
            original = fake.fetch(batchPath, init);
            return Promise.race([original, unanswered(init.signal)]);
        });
        settings.ui.theme = "held theme";
        chat.appendMessage(refJ, m("once", "only append"));
        await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
        const release = order === "before" ? fake.releaseBatchResponse : fake.releaseBatch;
        expect(release).toBeTypeOf("function");
        try {
            expect(revision()).toBe(initialRevision + (order === "before" ? 1 : 0));
            chat.setChatMeta(refK, { note: "edited while waiting" });
            // Even the waiting edit's debounce cannot bypass the lost-answer backoff.
            const [first] = batch.mock.calls[0];
            await vi.advanceTimersByTimeAsync(Math.ceil(baseAllowance(first)) + SAVE_DEBOUNCE_MS);
            expect(batch).toHaveBeenCalledTimes(1);
            expect(fake.chat("c", "k")!.data.note).toBe("");

            await vi.advanceTimersByTimeAsync(30_000);
            expect(fake.chat("c", "k")!.data.note).toBe("edited while waiting");
            const [sent, resent] = fake.batchBodies();
            expect(resent.ops).toContainEqual(sent.ops[0]);
            expect(sent.chats[0].groupId).toEqual(expect.any(String));
            expect(resent.chats).toContainEqual({ ...sent.chats[0], retry: true });
        } finally {
            release!();
            await original;
        }
        expect(fake.record("ui", "main")!.data.theme).toBe("held theme");
        expect(revision()).toBe(initialRevision + 1);
        expect(fake.texts("c", "j")).toEqual(["only append"]);
    },
);

it.each([
    { rate: 64, attempts: 1 },
    { rate: 16, attempts: 2 },
])("saves an 8 MiB upload at $rate KiB/s on attempt $attempts", async ({ rate, attempts }) => {
    const { fake, batch, chat, settings, sync } = await boot();
    const size = 8 * 1024 * 1024;
    const uploads: RequestInit[] = [];
    const uploadMs = (init: RequestInit) => (1000 * Buffer.byteLength(String(init.body))) / (rate * 1024);
    batch.mockImplementation(async (init) => {
        if (Buffer.byteLength(String(init.body)) >= size) {
            uploads.push(init);
            await transfer(uploadMs(init), init.signal);
        }
        return fake.fetch(batchPath, init);
    });
    chat.appendMessage(refJ, m("large", "x".repeat(size)));
    const flushing = sync.flushResources();
    await vi.advanceTimersByTimeAsync(0);
    expect(uploads).toHaveLength(1);
    if (attempts === 2) {
        // An answer for this independent record must preserve the chat group's doubled allowance.
        settings.ui.theme = "edited during upload";
        await vi.advanceTimersByTimeAsync(Math.ceil(baseAllowance(uploads[0])));
        expect(uploads[0].signal?.aborted).toBe(true);
        expect(fake.texts("c", "j")).toEqual([]);
        await advanceUntil(() => uploads.length === 2);
        expect(uploads).toHaveLength(2);
        expect(fake.record("ui", "main")!.data.theme).toBe("edited during upload");
    }
    await vi.advanceTimersByTimeAsync(Math.ceil(uploadMs(uploads[attempts - 1])));
    expect(fake.texts("c", "j").map((text) => text.length)).toEqual([size]);
    expect(uploads.map(({ signal }) => signal?.aborted)).toEqual(attempts === 1 ? [false] : [true, false]);
    await expect(settleFlush(flushing)).resolves.toEqual({ discarded: [], refused: [] });
});

it.each([
    { priorDispatch: false, doubt: "absent" },
    { priorDispatch: true, doubt: "preserved" },
])("leaves record doubt $doubt when signing times out", async ({ priorDispatch }) => {
    const { batch, fake, settings, sync } = await boot();
    const signing = vi.fn((_path: string, init: RequestInit) => unanswered(init.signal));
    if (priorDispatch) batch.mockImplementationOnce((init) => unanswered(init.signal));
    else authFetch.mockImplementationOnce(signing);
    settings.ui.theme = "original";
    const flushing = sync.flushResources();
    if (priorDispatch) {
        await vi.advanceTimersByTimeAsync(0);
        expect(batch).toHaveBeenCalledTimes(1);
        authFetch.mockImplementationOnce(signing);
    }
    await advanceUntil(() => signing.mock.calls.length === 1);
    const init = signing.mock.calls[0][1];
    settings.ui.theme = "newer text";
    const stored: string[] = [];
    batch.mockImplementation(async (request) => {
        const response = await fake.fetch(batchPath, request);
        stored.push(fake.record("ui", "main")!.data.theme);
        return response;
    });
    const allowance = baseAllowance(init) * (priorDispatch ? 2 : 1);
    await vi.advanceTimersByTimeAsync(Math.floor(allowance) - 1);
    expect(init.signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    expect(init.signal?.aborted).toBe(true);
    await expect(settleFlush(flushing)).resolves.toEqual({ discarded: [], refused: [] });
    expect(stored).toEqual(priorDispatch ? ["original", "newer text"] : ["newer text"]);
});

it("sets the mixed batch deadline from the UTF-8 bytes of the record, chats and reorder", async () => {
    const { batch, fake, chat, settings, sync } = await boot();
    // Withhold the committed answer until the request times out or cleanup releases it.
    const release = deferred();
    batch.mockImplementationOnce(async (init) => {
        const response = await fake.fetch(batchPath, init);
        await Promise.race([unanswered(init.signal), release.promise]);
        return response;
    });
    // Each part adds enough UTF-8 bytes to affect the timer even after millisecond rounding.
    const theme = "테마".repeat(32);
    const note = "메모 ☀️".repeat(32);
    const id = "새".repeat(64);
    const order = ["j", id, "k"];
    settings.ui.theme = theme;
    chat.setChatMeta(refJ, { note });
    chat.createChat("c", { id, name: "New", note: "", localLore: [], message: [] });
    chat.reorderChats("c", order);

    try {
        await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
        expect(batch).toHaveBeenCalledOnce();
        expect(fake.record("ui", "main")!.data.theme).toBe(theme);
        expect(fake.chat("c", "j")!.data.note).toBe(note);
        expect(fake.chat("c", id)!.data.name).toBe("New");
        expect(fake.order("c")!.ids).toEqual(order);
        const [first] = batch.mock.calls[0];
        await expectBaseDeadline(first);
    } finally {
        release.resolve();
        await expect(settleFlush(sync.flushResources())).resolves.toEqual({ discarded: [], refused: [] });
    }
});

it("extends a batch carrying a retried reorder and resets its allowance on an answer", async () => {
    const { batch, fake, chat, settings, sync } = await boot();
    const delayedAnswer = async (init: RequestInit) => {
        await transfer(60_000, init.signal);
        return Response.json({ error: "temporarily unavailable" }, { status: 503 });
    };
    batch
        .mockImplementationOnce((init) => unanswered(init.signal))
        .mockImplementationOnce(delayedAnswer)
        .mockImplementationOnce(delayedAnswer);
    chat.reorderChats("c", ["j", "k"]);
    const flushing = sync.flushResources();
    await vi.advanceTimersByTimeAsync(0);
    // The new record has had no aborts. The reorder extends the mixed batch's deadline.
    settings.ui.theme = "saved with reorder";
    await expect(settleFlush(flushing)).resolves.toEqual({ discarded: [], refused: [] });
    expect(batch.mock.calls.map(([init]) => init.signal?.aborted)).toEqual([true, false, true, false]);
    expect(fake.order("c")!.ids).toEqual(["j", "k"]);
    expect(fake.record("ui", "main")!.data.theme).toBe("saved with reorder");
});

it("returns to the base save allowance after a timed-out batch receives a 429 on retry", async () => {
    const { batch, settings } = await boot();
    batch
        .mockImplementationOnce((init) => unanswered(init.signal))
        .mockResolvedValueOnce(Response.json({ error: "Too many requests" }, { status: 429 }))
        .mockImplementationOnce((init) => unanswered(init.signal));
    settings.ui.theme = "retry this edit";

    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    expect(batch).toHaveBeenCalledTimes(1);
    const [first] = batch.mock.calls[0];
    await expectBaseDeadline(first);
    await advanceUntil(() => batch.mock.calls.length === 3);
    expect(batch).toHaveBeenCalledTimes(3);
    const [third] = batch.mock.calls[2];
    expect(third.body).toBe(first.body);
    await expectBaseDeadline(third);
});

it("uses the base allowance for a reorder queued while an earlier reorder of that character times out", async () => {
    const { batch, chat } = await boot();
    batch
        .mockImplementationOnce((init) => unanswered(init.signal))
        .mockImplementationOnce((init) => unanswered(init.signal));
    chat.reorderChats("c", ["j", "k"]);
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    expect(batch).toHaveBeenCalledTimes(1);
    const [first] = batch.mock.calls[0];
    expect(JSON.parse(String(first.body)).chatOrders).toEqual([
        expect.objectContaining({ characterId: "c", ids: ["j", "k"] }),
    ]);

    chat.reorderChats("c", ["k", "j"]);
    await expectBaseDeadline(first);
    expect(batch).toHaveBeenCalledTimes(1);
    await advanceUntil(() => batch.mock.calls.length === 2);
    expect(batch).toHaveBeenCalledTimes(2);
    const [second] = batch.mock.calls[1];
    expect(JSON.parse(String(second.body)).chatOrders).toEqual([
        expect.objectContaining({ characterId: "c", ids: ["k", "j"] }),
    ]);
    await expectBaseDeadline(second);
});

it("bounds stalled atomic uninstalls, releases saving, and reads back plugins and pluginStorage after uncertain failures", async () => {
    const { fake, settings, sync } = await boot();
    const ps = await import("../pluginStorageStore.svelte");
    const { ResourceRequestDeadlineError, requestAllowanceMs } = await import("../resourceClient");
    const { pluginFixture } = await import("../../plugins/tests/pluginsMock");

    const targetPlugin = pluginFixture("Hang plug");
    const keepPlugin = pluginFixture("Survivor plug");
    settings.plugins = [targetPlugin, keepPlugin];
    ps.setOwnedPluginStorageItem(targetPlugin.name, "k", "gone");
    ps.setOwnedPluginStorageItem(keepPlugin.name, "k", "kept");
    await expect(settleFlush(sync.flushResources())).resolves.toEqual({ discarded: [], refused: [] });
    const revision = fake.record("plugins", "main")!.revision;

    const prevImpl = authFetch.getMockImplementation()!;
    authFetch.mockImplementation((path, init = {}, options) => {
        if (path !== "/api/plugins/uninstall") return prevImpl(path, init, options);
        options?.beforeDispatch?.();
        // Server commits the uninstall, while the client's HTTP response stalls past the deadline.
        fake.set("plugins", "main", [keepPlugin]);
        fake.set("pluginStorage", "main", {
            _ownedPluginStorage: { [`${keepPlugin.name}\u0000k`]: "kept" },
        });
        return unanswered(init.signal);
    });

    const pending = sync.uninstallPluginWithStorage(targetPlugin.name, { deleteOwnedStorage: true });
    const caught = pending.catch((error) => error);
    const allowance = requestAllowanceMs(
        Buffer.byteLength(
            JSON.stringify({ name: targetPlugin.name, baseRevision: revision, deleteOwnedStorage: true }),
        ),
        0,
    );
    await vi.advanceTimersByTimeAsync(allowance);
    const error = await caught;
    expect(error).toBeInstanceOf(ResourceRequestDeadlineError);
    expect((error as InstanceType<typeof ResourceRequestDeadlineError>).notSent).toBe(false);

    // Scheduled refresh reads back both records and subsequent saves proceed unblocked.
    await advanceUntil(() => settings.plugins.length === 1);
    expect(settings.plugins).toEqual([keepPlugin]);
    expect(ps.getOwnedPluginStorageValue(targetPlugin.name, "k")).toBeNull();
    expect(ps.getOwnedPluginStorageValue(keepPlugin.name, "k")).toBe("kept");

    settings.ui.theme = "unblocked-after-deadline";
    await expect(settleFlush(sync.flushResources())).resolves.toEqual({ discarded: [], refused: [] });
    expect((fake.record("ui", "main")?.data as { theme?: string })?.theme).toBe("unblocked-after-deadline");
});

it.each([
    { storageBase: "unchanged", deleteOwnedStorage: false, readback: false },
    { storageBase: "matching", deleteOwnedStorage: true, readback: false },
    { storageBase: "advanced", deleteOwnedStorage: true, readback: true },
    { storageBase: "summary omitted", deleteOwnedStorage: true, readback: true },
] as const)(
    "reconciles a compact uninstall acknowledgement with storage $storageBase",
    async ({ storageBase, deleteOwnedStorage, readback }) => {
        const { fake, settings, sync, pluginStorageStore } = await boot();
        const { pluginFixture } = await import("../../plugins/tests/pluginsMock");
        const allowReadback = deferred<void>();
        onTestFinished(() => allowReadback.resolve());
        const remove = pluginFixture("Remove");
        const keep = pluginFixture("Keep");
        const removedKey = `${remove.name}\u0000key`;
        const retained = { [`${keep.name}\u0000key`]: "retained" };
        const heldStorage = { shared: "original", _ownedPluginStorage: { ...retained, [removedKey]: "delete me" } };
        const committedStorage = {
            shared: storageBase === "advanced" ? "another tab's value" : heldStorage.shared,
            _ownedPluginStorage: deleteOwnedStorage ? retained : heldStorage._ownedPluginStorage,
        };
        settings.plugins = [remove, keep];
        pluginStorageStore.replacePluginCustomStorage(
            heldStorage,
            (await import("../records.svelte")).pluginStorageRevision(),
        );
        await sync.flushResources();
        const pluginsBase = fake.record("plugins", "main")!.revision;
        fake.requests.length = 0;
        authFetch.mockClear();

        const uninstallPath = "/api/plugins/uninstall";
        const readbackPath = "/api/resources/pluginStorage/main";
        const dispatch = authFetch.getMockImplementation()!;
        authFetch.mockImplementation(async (path, init, options) => {
            if (path === readbackPath && readback) await allowReadback.promise;
            if (path !== uninstallPath) return dispatch(path, init, options);
            options?.beforeDispatch?.();
            if (storageBase === "advanced") {
                fake.set("pluginStorage", "main", { ...heldStorage, shared: committedStorage.shared });
            }
            const baseRevision = fake.record("pluginStorage", "main")!.revision;
            fake.set("plugins", "main", [keep]);
            if (deleteOwnedStorage) fake.set("pluginStorage", "main", committedStorage);
            const revision = fake.record("pluginStorage", "main")!.revision;
            const answer: PluginUninstallResult = {
                version: 1,
                epoch: fake.store.epoch(),
                plugins: {
                    state: "changed",
                    baseRevision: pluginsBase,
                    revision: fake.record("plugins", "main")!.revision,
                    removedKeys: [remove.name],
                },
                pluginStorage: deleteOwnedStorage
                    ? {
                          state: "changed",
                          baseRevision,
                          revision,
                          removedKeys: storageBase === "summary omitted" ? null : [removedKey],
                      }
                    : { state: "unchanged", revision },
                removedPluginCount: 1,
                removedOwnedCount: Number(deleteOwnedStorage),
            };
            return Response.json(answer);
        });

        const pending = sync
            .uninstallPluginWithStorage(remove.name, { deleteOwnedStorage })
            .catch((error: unknown) => error);
        // A canonical read can still be in flight when the user edits storage locally.
        await vi.advanceTimersByTimeAsync(0);
        expect(authFetch.mock.calls.filter(([path]) => path === readbackPath)).toHaveLength(readback ? 1 : 0);
        const committedRevision = fake.record("pluginStorage", "main")!.revision;
        if (!readback) {
            await expect(pending).resolves.toBe(true);
            expect(settings.plugins).toEqual([keep]);
            expect(settings.pluginStorage).toEqual(committedStorage);
            await sync.flushResources();
            expect(fake.batchCount()).toBe(0);
        }
        pluginStorageStore.setPluginStorageItem("local", "new value");
        const save = sync.flushResources().catch((error: unknown) => error);
        if (readback) {
            await vi.advanceTimersByTimeAsync(0);
            expect(fake.batchCount()).toBe(0);
            allowReadback.resolve();
        }

        await expect(pending).resolves.toBe(true);
        await expect(save).resolves.toEqual({ discarded: [], refused: [] });
        expect(settings.plugins).toEqual([keep]);
        const merged = { ...committedStorage, _pluginStorage: { local: "new value" } };
        expect(settings.pluginStorage).toEqual(merged);
        expect(fake.record("pluginStorage", "main")!.data).toEqual(merged);
        expect(fake.batchBodies()).toMatchObject([
            { ops: [{ kind: "pluginStorage", id: "main", baseRevision: committedRevision }] },
        ]);
    },
);

it.each([
    { changedElsewhere: false, outcome: "keeps" },
    { changedElsewhere: true, outcome: "reports the loss of" },
])(
    "$outcome a plugin setting typed while another plugin's removal waits (changed elsewhere too: $changedElsewhere)",
    async ({ changedElsewhere }) => {
        const { fake, settings, sync, collectionStore } = await boot();
        const { alertReloadNotice } = await import("../../alert");
        const { language } = await import("src/lang");
        const { pluginFixture } = await import("../../plugins/tests/pluginsMock");
        const remove = pluginFixture("Remove");
        const keep = { ...pluginFixture("Keep"), realArg: { key: "old", other: "old" } };
        settings.plugins = [remove, keep];
        await sync.flushResources();
        const baseRevision = fake.record("plugins", "main")!.revision;

        const answer = deferred<void>();
        const dispatch = authFetch.getMockImplementation()!;
        authFetch.mockImplementation(async (path, init, options) => {
            if (path !== "/api/plugins/uninstall") return dispatch(path, init, options);
            fake.set("plugins", "main", [keep]);
            const { revision } = fake.record("plugins", "main")!;
            if (changedElsewhere) fake.set("plugins", "main", [{ ...keep, realArg: { key: "theirs", other: "old" } }]);
            await answer.promise;
            return Response.json({
                version: 1,
                epoch: fake.store.epoch(),
                // Without the removed names the record is read back, with what another device saved since.
                plugins: {
                    state: "changed",
                    baseRevision,
                    revision,
                    removedKeys: changedElsewhere ? null : [remove.name],
                },
                pluginStorage: { state: "absent", revision: null },
                removedPluginCount: 1,
                removedOwnedCount: 0,
            } satisfies PluginUninstallResult);
        });

        const pending = sync.uninstallPluginWithStorage(remove.name, { deleteOwnedStorage: false });
        await vi.advanceTimersByTimeAsync(0);
        collectionStore.setPluginArgument(keep.name, "key", "typed");
        answer.resolve();
        await expect(pending).resolves.toBe(true);
        await settleFlush(sync.flushResources());

        const expected = [{ ...keep, realArg: { key: changedElsewhere ? "theirs" : "typed", other: "old" } }];
        expect(settings.plugins).toEqual(expected);
        expect(fake.record("plugins", "main")!.data).toEqual(expected);
        if (changedElsewhere) expect(alertReloadNotice).toHaveBeenCalledExactlyOnceWith(language.resourceReloaded);
        else expect(alertReloadNotice).not.toHaveBeenCalled();
    },
);
