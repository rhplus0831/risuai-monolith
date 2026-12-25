import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type {
    CharacterVersionMergeAnswer,
    CharacterVersionMergeRequest,
    CharacterVersionMeta,
} from "../../../shared/characterVersions.ts";
import type { ChatOp } from "../../../shared/chats.ts";
import { RESOURCE_EPOCH_HEADER } from "../../../shared/resources.ts";
import { textHash } from "../../../shared/textHash.ts";
import { translationSourceHash } from "../../../shared/translation/hash.ts";
import { expectationOf } from "src/ts/storage/chatExpectation";
import type { DraftEntry, DraftInput, DraftJournal, RecordLayerValues } from "src/ts/storage/draftJournal";
import { expectedRemoval, expectedTextPatch } from "src/ts/storage/tests/expectedTextEdit";
import { createFakeLockManager } from "src/ts/storage/tests/fakeLockManager";
import { characterTrashTransport } from "src/ts/storage/tests/fakeResourceServer";
import { advanceUntil, settleFlush } from "src/ts/storage/tests/flushRetry";
import { bootMutations, m, plain, refK, warmMutationGraph } from "src/ts/storage/tests/mutationStoresHarness";
import type { StoreBackedServer } from "src/ts/storage/tests/storeBackedServer";

const io = vi.hoisted(() => ({
    server: null as StoreBackedServer | null,
    signingUnavailable: false,
    confirm: vi.fn<typeof import("src/ts/alert").alertConfirm>(),
    normal: vi.fn<typeof import("src/ts/alert").alertNormal>(),
    error: vi.fn<typeof import("src/ts/alert").alertError>(),
    download: vi.fn<typeof import("src/ts/globalApi.svelte").downloadFile>(),
}));
vi.mock("src/ts/storage/serverAuth", async () =>
    (await import("src/ts/storage/tests/serverAuthMock")).createServerAuthMock({
        authFetch: async (path, init, options) => {
            if (io.signingUnavailable && path === "/api/resources/batch") throw new Error("Signing unavailable");
            options?.beforeDispatch?.();
            return io.server!.fetch(path, init);
        },
    }),
);
vi.mock("src/ts/alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertConfirm: io.confirm,
        alertNormal: io.normal,
        alertError: io.error,
    }),
);
vi.mock("src/ts/diagnostics/collector", async () =>
    (await import("src/ts/diagnostics/tests/collectorMock")).createCollectorMock(),
);
// Downloads are the I/O boundary; recovery, mutation stores and saving all run unchanged.
vi.mock("src/ts/globalApi.svelte", async (original) => ({
    ...(await original<typeof import("src/ts/globalApi.svelte")>()),
    downloadFile: io.download,
}));

let h: Awaited<ReturnType<typeof bootMutations>>;
let journal: DraftJournal;
let drafts: typeof import("src/ts/storage/recoveryDrafts.svelte");
let recovery: typeof import("src/ts/storage/journalRecovery");
let language: typeof import("src/lang").language;
let target: HTMLDivElement;
let svelte: typeof import("svelte");
let mounted: ReturnType<typeof svelte.mount> | undefined;
const listeners: [EventTarget, string, EventListenerOrEventListenerObject][] = [];
const batchPath = (path: string) => path === "/api/resources/batch";
const epoch = () => h.fake.store.epoch();
const chatGroups = () => h.fake.batchBodies().flatMap((body) => body.chats ?? []);
const recordTarget = "ui\0main";
const FOUR_DAYS_MS = 4 * 24 * 60 * 60 * 1000;
const originalGlobals = new Map(
    ["indexedDB", "IDBKeyRange"].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]),
);

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => (resolve = done));
    return { promise, resolve };
}

async function settle() {
    await vi.advanceTimersByTimeAsync(0);
    await journal.listDrafts();
    await svelte.tick();
    svelte.flushSync();
}

/**
 * Holds the flush's resend after the first batch's failure or lost answer: the resend stays
 * unanswered (`releaseBatch` lets it through), so an Apply waiting on the save stops at its deadline.
 */
function holdResend(first: "failed" | "lost") {
    if (first === "failed") {
        // A failed request returns before the hold applies: the hold catches the resend.
        h.fake.holdNextBatch = true;
        return;
    }
    h.fake.dropNextBatchResponse = true;
    h.fake.beforeNextBatch = () => {
        h.fake.holdNextBatch = true;
    };
}

/** Applies a draft as if the question named, and the user confirmed, all it replaces. */
const applyConfirmed = async (entry: DraftEntry) =>
    recovery.applyRecoveryDraft(entry, (await recovery.recoveryDraftReplacements(entry)).units);

/** An Apply whose save stays unanswered: it rejects at its save deadline, with the resend in flight. */
async function expectApplyTimeout(entry: DraftEntry) {
    const { ResourceFlushTimeoutError } = await import("src/ts/storage/resourceFlushWait");
    await expect(settleFlush(applyConfirmed(entry))).rejects.toBeInstanceOf(ResourceFlushTimeoutError);
    expect(h.fake.releaseBatch).not.toBeNull();
}

async function put(input: DraftInput): Promise<DraftEntry> {
    const id = await journal.putDraft(input);
    expect(id).not.toBeNull();
    await drafts.recoveryDrafts.refresh();
    return drafts.recoveryDrafts.entries.find((entry) => entry.id === id)!;
}

// The download must preserve the durable payload; the JSON envelope is not part of the user contract.
function strings(value: unknown): string[] {
    if (typeof value === "string") return [value];
    if (value && typeof value === "object") return Object.values(value).flatMap(strings);
    return [];
}

function recordInput(): DraftInput & { scope: "record" } {
    return {
        epoch: epoch(),
        scope: "record",
        target: recordTarget,
        layers: {
            latest: {
                op: "update",
                baseRevision: h.fake.record("ui", "main")!.revision,
                text: JSON.stringify({ ...plain(h.fake.record("ui", "main")!.data), theme: "recovered" }),
            },
        },
    };
}

function chatInput(ops: ChatOp[], chatId = "k"): DraftInput & { scope: "chat" } {
    return {
        epoch: epoch(),
        scope: "chat",
        target: `c\0${chatId}`,
        layers: {
            pending: {
                baseRevision: h.fake.chat("c", chatId)?.revision ?? null,
                groupId: "old-page-group",
                ops: ops.map((op) => ({ op })),
            },
        },
    };
}

async function remainder(
    source: DraftEntry,
    ops: ChatOp[],
    chatId = "k",
    baseRevision = h.fake.chat("c", chatId)!.revision,
) {
    const rows = await journal.listDrafts();
    expect(rows).toHaveLength(1);
    const [kept] = rows;
    expect(kept.id).not.toBe(source.id);
    expect(kept).toMatchObject({
        scope: "chat",
        epoch: source.epoch,
        createdAt: source.createdAt,
        target: `c\0${chatId}`,
    });
    expect(kept.changedAt).toBe(source.changedAt);
    if (kept.scope !== "chat") throw new Error("Missing chat remainder");
    expect(Object.keys(kept.layers)).toEqual(["pending"]);
    expect(kept.layers.pending!.value).toEqual({
        ops: ops.map((op) => ({ op })),
        baseRevision,
        groupId: expect.any(String),
    });
    expect(kept.layers.pending!.value.groupId).not.toBe("old-page-group");
    expect(drafts.recoveryDrafts.entries).toMatchObject([{ id: kept.id }]);
    return kept;
}

const snapshot = () => ({
    id: "gone",
    name: "Lost story",
    note: "durable note",
    localLore: [],
    message: [m("snapshot-message", "Saved snapshot text", "char")],
});

function inputFor(kind: string): DraftInput {
    if (kind === "record") return recordInput();
    if (kind === "order")
        return {
            epoch: epoch(),
            scope: "order",
            target: "c",
            layers: { latest: { baseRevision: null, ids: ["j", "k"] } },
        };
    if (kind === "another epoch") return { ...recordInput(), epoch: "before-restore" };
    const input = chatInput([{ op: "setText", id: "a", text: "draft message" }], kind === "chat" ? "k" : "gone");
    if (kind === "gone chat with snapshot") input.layers.pending!.createSnapshot = snapshot();
    return input;
}

async function render(notice = false) {
    const component = notice
        ? (await import("./ReloadNotice.svelte")).default
        : (await import("./RecoveryDrafts.svelte")).default;
    mounted = svelte.mount(component, { target });
    svelte.flushSync();
    await settle();
}

function button(label: string, root: ParentNode = target) {
    const found = [...root.querySelectorAll<HTMLButtonElement>("button")].find(
        (node) => node.textContent?.trim() === label || node.getAttribute("aria-label") === label,
    );
    expect(found, `Button ${label}`).toBeDefined();
    return found!;
}

function row() {
    const found = target.querySelector("li");
    expect(found).not.toBeNull();
    return found!;
}

function sentRecords() {
    return h.fake.batchBodies().flatMap((body) => body.ops ?? []);
}

async function trashCharacterOnServer() {
    const marked = await characterTrashTransport(h.fake).fetch("/api/character-trash/trash", {
        method: "POST",
        headers: { [RESOURCE_EPOCH_HEADER]: epoch() },
        body: JSON.stringify({ characterId: "c", revision: h.fake.record("characters", "c")!.revision }),
    });
    expect(marked.status).toBe(200);
    return h.sync.captureCharacterTrash("c");
}

/** Another device merges a card into "c" and keeps the existing chats on the card it had. */
function mergeCardElsewhere(chaId: string): CharacterVersionMeta {
    const store = h.fake.store as typeof h.fake.store & {
        mergeCharacterVersion(
            request: CharacterVersionMergeRequest,
            epoch: string,
            held: (characterId: string) => boolean,
        ): CharacterVersionMergeAnswer;
    };
    h.fake.set("characters", chaId, { chaId, name: `Card ${chaId}` });
    const { version } = store.mergeCharacterVersion(
        {
            targetChaId: "c",
            sourceChaId: chaId,
            targetRevision: h.fake.record("characters", "c")!.revision,
            sourceRevision: h.fake.record("characters", chaId)!.revision,
            snapshotLabel: `Before ${chaId}`,
            existingChatsMode: "pinPrevious",
        },
        epoch(),
        () => false,
    );
    expect(version).toBeDefined();
    return version;
}

/** This tab hears of another device's write and takes the record over. */
async function receive(kind: string, id = "main") {
    h.sync.noteRemoteChanges({
        resources: [{ kind, id, revision: h.fake.record(kind, id)!.revision }],
        chats: [],
        chatOrders: [],
    });
    await vi.advanceTimersByTimeAsync(1000);
    await settle();
    expect(h.sync.heldRecordSnapshot(kind, id)!.revision).toBe(h.fake.record(kind, id)!.revision);
}

/** This tab's edit meets another device's write: the server's copy wins and the edit is filed as a draft. */
async function conflictDraft(edit: () => void, elsewhere: () => void) {
    h.fake.beforeNextBatch = elsewhere;
    edit();
    await settleFlush(h.sync.flushResources());
    await advanceUntil(() => drafts.recoveryDrafts.entries.length > 0);
}

/** Chooses Apply in the open dialog and waits for its notice. Returns the question it asked. */
async function applyInDialog() {
    const notices = () => io.normal.mock.calls.length + io.error.mock.calls.length;
    const before = notices();
    io.confirm.mockClear();
    button(language.apply, row()).click();
    await advanceUntil(() => notices() > before);
    await settle();
    expect(io.confirm).toHaveBeenCalledOnce();
    return io.confirm.mock.calls[0][0] as string;
}

const moduleItem = (id: string, description: string) => ({ id, name: `Module ${id}`, description });
const savedModules = () =>
    (h.fake.record("modules", "main")!.data as ReturnType<typeof moduleItem>[]).map(({ id, description }) => [
        id,
        description,
    ]);

beforeAll(() =>
    warmMutationGraph(async () => {
        await import("src/ts/storage/journalRecovery");
        await import("./RecoveryDrafts.svelte");
        await import("./ReloadNotice.svelte");
        await import("src/ts/setting/advancedSettingsData");
        await import("src/ts/setting/searchIndex");
    }),
);

beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    io.signingUnavailable = false;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(new Date("2026-10-28T12:00:00Z"));
    localStorage.clear();
    sessionStorage.clear();
    vi.stubGlobal("indexedDB", new IDBFactory());
    vi.stubGlobal("IDBKeyRange", IDBKeyRange);
    vi.spyOn(navigator, "locks", "get").mockReturnValue(createFakeLockManager());
    // A fresh module graph represents a page. Remove every page listener at teardown.
    for (const object of [window, document]) {
        const add = object.addEventListener.bind(object);
        vi.spyOn(object, "addEventListener").mockImplementation((name, listener, options) => {
            if (listener) listeners.push([object, name, listener]);
            add(name, listener, options);
        });
    }
    io.confirm.mockResolvedValue(true);
    io.download.mockResolvedValue();
    svelte = await import("svelte");
    h = await bootMutations((server) => (io.server = server));
    journal = (await import("src/ts/storage/draftJournal")).pageDraftJournal();
    expect(await journal.start()).toBe(true);
    drafts = await import("src/ts/storage/recoveryDrafts.svelte");
    recovery = await import("src/ts/storage/journalRecovery");
    language = (await import("src/lang")).language;
    target = document.createElement("div");
    document.body.appendChild(target);
});

afterEach(async () => {
    if (mounted) await svelte.unmount(mounted);
    mounted = undefined;
    target?.remove();
    h?.sync.stopResourceSync();
    io.server?.releaseBatch?.();
    io.server?.releaseBatchResponse?.();
    await journal?.close();
    drafts?.recoveryDrafts.close();
    drafts?.recoveryDrafts.replace([], epoch());
    for (const [object, name, listener] of listeners.splice(0)) object.removeEventListener(name, listener);
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    for (const [key, descriptor] of originalGlobals) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
    }
    io.server?.close();
    io.server = null;
});

describe("recovery drafts", () => {
    it("stays refreshing until both reads settle and keeps interleaved removals and replacements", async () => {
        const view = drafts.recoveryDrafts;
        const removed = await put(recordInput());
        const retained = await put(chatInput([{ op: "setText", id: "b", text: "Recovered B" }]));
        const first = deferred<DraftEntry[]>();
        const second = deferred<DraftEntry[]>();
        vi.spyOn(journal, "listDrafts").mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
        const older = view.refresh();
        const newer = view.refresh();
        expect(view.refreshing).toBe(true);

        await view.remove(removed.id);
        second.resolve([removed, retained]);
        await newer;
        expect(view.refreshing).toBe(true);
        expect(view.entries.map(({ id }) => id)).toEqual([retained.id]);

        view.replace([], epoch());
        first.resolve([removed, retained]);
        await older;
        expect(view.refreshing).toBe(false);
        expect(view.entries).toEqual([]);
    });

    it.each(["edit", "untrash", "create"] as const)(
        "applies a character %s draft when the browser sees a four-day-old trash mark",
        async (kind) => {
            const trashTime = Date.now();
            const id = kind === "create" ? "missing" : "c";
            if (kind !== "create") await trashCharacterOnServer();
            vi.setSystemTime(trashTime + FOUR_DAYS_MS);
            h.fake.requests.length = 0;
            const intended = {
                ...(id === "c" ? plain(h.characterStore.findCharacter(id)) : { chaId: id, name: "Gone" }),
                desc: "durable edit",
                trashTime: kind === "untrash" ? 0 : trashTime,
            };
            const entry = await put({
                epoch: epoch(),
                scope: "record",
                target: `characters\0${id}`,
                layers: {
                    latest: {
                        op: kind === "create" ? "create" : "update",
                        baseRevision: h.fake.record("characters", id)?.revision ?? null,
                        text: JSON.stringify(intended),
                    },
                },
            });

            expect(await recovery.applyRecoveryDraft(entry)).toEqual({ skipped: [] });
            const saved = { chaId: id, desc: "durable edit" };
            expect(h.fake.record("characters", id)?.data).toMatchObject({
                ...saved,
                trashTime: kind === "create" ? trashTime + FOUR_DAYS_MS : trashTime,
            });
            expect(h.characterStore.findCharacter(id)).toMatchObject(saved);
            expect(sentRecords()).toContainEqual(expect.objectContaining({ kind: "characters", id }));
            expect(await journal.listDrafts()).toEqual([]);
            expect(drafts.recoveryDrafts.entries).toEqual([]);
        },
    );

    it("lists the oldest change first and, of the same moment, what the others need", async () => {
        const now = Date.now();
        const row = (id: string, input: DraftInput, changedAt?: number) => {
            const layers = Object.entries(input.layers ?? {}).map(([name, value]) => [name, { version: 1, value }]);
            return { ...input, type: "draft", id, createdAt: now, changedAt, layers: Object.fromEntries(layers) };
        };
        const edit: ChatOp = { op: "setText", id: "a", text: "Typed" };
        const { pending } = chatInput([edit]).layers;
        const resend = { baseRevision: null, groupId: "sent", ops: [edit], seq: 1, inDoubt: true };
        drafts.recoveryDrafts.replace(
            [
                row("order", inputFor("order"), now - 1000),
                row("typed after the request", { ...chatInput([]), layers: { pending } }, now - 1000),
                row("refused a moment ago", recordInput()),
                row("sent", { ...chatInput([]), layers: { resend } }, now - 1000),
                row("setting", recordInput(), now - 1000),
                row("days ago", chatInput([edit]), now - FOUR_DAYS_MS),
            ] as unknown as DraftEntry[],
            epoch(),
        );
        await render();
        expect(drafts.recoveryDrafts.entries.map(({ id }) => id)).toEqual([
            "days ago",
            "setting",
            "sent",
            "typed after the request",
            "order",
            "refused a moment ago",
        ]);
    });

    it("keeps a version made elsewhere when an older draft of the whole character is applied", async () => {
        const first = mergeCardElsewhere("d");
        await receive("characters", "c");
        const edited = h.fake.record("characters", "c")!;
        // As an older build stored it: the whole card, with the version list of its time.
        const entry = await put({
            epoch: epoch(),
            scope: "record",
            target: "characters\0c",
            layers: {
                latest: {
                    op: "update",
                    baseRevision: edited.revision,
                    text: JSON.stringify({ ...edited.data, desc: "durable edit" }),
                },
            },
        });
        const second = mergeCardElsewhere("e");
        await receive("characters", "c");

        expect(await applyConfirmed(entry)).toEqual({ skipped: [] });
        expect(h.fake.record("characters", "c")!.data).toMatchObject({
            desc: "durable edit",
            versions: [first, second],
        });
        expect(plain(h.characterStore.findCharacter("c"))).toMatchObject({
            desc: "durable edit",
            versions: [first, second],
        });
        expect(await journal.listDrafts()).toEqual([]);
    });

    it("refuses Apply for a group chat draft and keeps it available to export or discard", async () => {
        const entry = await put(chatInput([{ op: "setText", id: "a", text: "Archived edit" }]));
        const { patchRawCharacter } = await import("src/ts/storage/records.svelte");
        patchRawCharacter("c", [["type", "group"]]);
        expect(recovery.recoveryDraftDetails(entry).canApply).toBe(false);
        await expect(recovery.applyRecoveryDraft(entry)).rejects.toThrow();
        expect(await journal.listDrafts()).toMatchObject([{ id: entry.id }]);

        await render();
        const actions = [...row().querySelectorAll("button")].map((node) => node.textContent?.trim());
        expect(actions).not.toContain(language.apply);
        expect(actions).toContain(language.export);
        expect(actions).toContain(language.recoveryDrafts.discard);
    });

    it("names the draft of a missing character that has to be applied before those of its chats", async () => {
        const input = chatInput([], "gone");
        input.target = "new\0gone";
        input.layers.pending!.createSnapshot = snapshot();
        const chat = await put(input);
        const order = await put({ ...(inputFor("order") as DraftInput & { scope: "order" }), target: "new" });
        // Without its copy this chat cannot come back with its character.
        await put({ ...chatInput([{ op: "setText", id: "a", text: "Edited" }]), target: "new\0old" });
        await render();
        const shown = () =>
            [...target.querySelectorAll("li")].map((item) => ({
                name: item.querySelector("h3")!.textContent,
                missing: item.textContent!.includes(language.recoveryDrafts.missingCharacter),
                first: item.textContent!.includes(language.recoveryDrafts.applyCharacterFirst("Alice")),
            }));
        const named = (name: string, missing: boolean, first: boolean) => [
            { name: `Lost story · ${name}`, missing, first },
            { name: `${language.unnamedCharacter} · ${name}`, missing: true, first: false },
            { name: `${name} · ${language.recoveryDrafts.chatOrder}`, missing, first },
        ];
        expect(shown()).toEqual(expect.arrayContaining(named(language.unnamedCharacter, true, false)));

        const intent = {
            op: "create" as const,
            baseRevision: null,
            text: JSON.stringify({ chaId: "new", name: "Alice" }),
        };
        const character = { epoch: epoch(), scope: "record" as const, target: "characters\0new" };
        const deletion = await put({ ...character, layers: { latest: { ...intent, op: "delete", text: null } } });
        await settle();
        expect(shown()).toEqual(expect.arrayContaining(named(language.unnamedCharacter, true, false)));
        await drafts.recoveryDrafts.remove(deletion.id);

        const entry = await put({ ...character, layers: { latest: intent } });
        await settle();
        expect(shown()).toEqual(expect.arrayContaining(named("Alice", false, true)));
        for (const waiting of [chat, order])
            await expect(recovery.applyRecoveryDraft(waiting)).rejects.toThrow("Alice");

        expect(await applyConfirmed(entry)).toEqual({ skipped: [] });
        for (const waiting of [chat, order]) expect(recovery.recoveryDraftDetails(waiting).canApply).toBe(true);
        expect(await applyConfirmed(chat)).toEqual({ skipped: [] });
        expect(h.fake.record("characters", "new")!.data).toMatchObject({ name: "Alice" });
        expect(h.fake.texts("new", chat.id)).toEqual(["Saved snapshot text"]);
    });

    it("requires restoring a trashed source chat before applying its draft", async () => {
        const entry = await put(chatInput([{ op: "setText", id: "a", text: "Keep this edit" }]));
        h.chat.installChatTrashState(refK, h.fake.chat("c", "k")!.revision, Date.now());

        await render();

        expect(recovery.recoveryDraftDetails(entry).canApply).toBe(false);
        expect(row().textContent).toContain(language.recoveryDrafts.chatTrashed);
        const enabled = [...row().querySelectorAll("button:enabled")].map((node) => node.textContent?.trim());
        expect(enabled).not.toContain(language.apply);
        expect(button(language.export, row()).disabled).toBe(false);
        expect(button(language.recoveryDrafts.discard, row()).disabled).toBe(false);
    });

    it.each(["chat", "character"] as const)("requires restoring a kept message's trashed %s first", async (trashed) => {
        await journal.fileComposer("c\0k", { input: "Kept", translate: "", files: [] }, Date.now());
        await drafts.recoveryDrafts.refresh();
        const { applyRawCharacter } = await import("src/ts/storage/records.svelte");
        const card = plain(h.characterStore.findCharacter("c")!);
        const trash = (at: number | null) =>
            trashed === "chat"
                ? h.chat.installChatTrashState(refK, h.fake.chat("c", "k")!.revision, at)
                : applyRawCharacter("c", at === null ? card : { ...card, trashTime: at });
        trash(Date.now());
        await render();

        const offered = () => [...row().querySelectorAll("button")].map((node) => node.textContent?.trim());
        const { [`${trashed}Trashed` as const]: reason, discard } = language.recoveryDrafts;
        expect(row().textContent).toContain(reason);
        expect(offered()).toEqual([language.copy, language.export, discard]);
        trash(null);
        await settle();
        expect(offered()).toEqual([language.apply, language.copy, language.export, discard]);
    });

    it("keeps a character trash draft exportable when the server deletes the character before saving", async () => {
        const { revision } = await trashCharacterOnServer();
        vi.setSystemTime(Date.now() + FOUR_DAYS_MS);
        h.fake.requests.length = 0;
        const text = JSON.stringify({ ...plain(h.characterStore.findCharacter("c")), desc: "durable edit" });
        const entry = await put({
            epoch: epoch(),
            scope: "record",
            target: "characters\0c",
            layers: {
                latest: { op: "update", baseRevision: revision, text },
            },
        });
        h.fake.beforeNextBatch = async () => {
            await characterTrashTransport(h.fake).fetch("/api/character-trash/delete", {
                method: "POST",
                headers: { [RESOURCE_EPOCH_HEADER]: epoch() },
                body: JSON.stringify({ characterId: "c", revision }),
            });
        };

        await expect(settleFlush(recovery.applyRecoveryDraft(entry))).rejects.toThrow(language.recoveryDrafts.notSaved);
        expect(sentRecords()).toContainEqual(
            expect.objectContaining({ kind: "characters", id: "c", baseRevision: revision }),
        );
        expect(h.fake.record("characters", "c")).toBeNull();
        expect(await journal.listDrafts()).toContainEqual(
            expect.objectContaining({ id: entry.id, target: entry.target, layers: entry.layers }),
        );

        await drafts.recoveryDrafts.refresh();
        const kept = drafts.recoveryDrafts.entries.find(({ id }) => id === entry.id);
        expect(kept).toEqual(entry);
        await drafts.recoveryDrafts.export(kept!);
        expect(io.download).toHaveBeenCalledTimes(1);
        expect(strings(JSON.parse(io.download.mock.calls[0][1] as string))).toContain(text);
        expect(await journal.listDrafts()).toContainEqual(expect.objectContaining({ id: entry.id }));
    });

    it.each(["record", "chat", "gone chat with snapshot", "gone chat without snapshot", "order", "another epoch"])(
        "exports %s without removal and discards it only after confirmation",
        async (kind) => {
            const input = inputFor(kind);
            const entry = await put(input);
            const before = h.serverText();
            await render();
            const canApply = kind !== "gone chat without snapshot" && kind !== "another epoch";
            expect([...row().querySelectorAll("button")].some((node) => node.textContent === language.apply)).toBe(
                canApply,
            );
            expect(recovery.recoveryDraftDetails(entry).canApply).toBe(canApply);
            if (!canApply) {
                await expect(recovery.applyRecoveryDraft(entry)).rejects.toThrow();
                expect(h.fake.batchCount()).toBe(0);
            }

            button(language.export, row()).click();
            await settle();
            expect(io.download).toHaveBeenCalledTimes(1);
            const [filename, json] = io.download.mock.calls[0];
            expect(filename).toMatch(/\.json$/);
            expect(strings(JSON.parse(json as string))).toEqual(expect.arrayContaining(strings(input.layers)));
            await drafts.exportDrafts();
            expect(strings(JSON.parse(io.download.mock.calls[1][1] as string))).toEqual(
                expect.arrayContaining(strings(input.layers)),
            );
            expect((await journal.listDrafts()).map((draft) => draft.id)).toEqual([entry.id]);
            expect(drafts.recoveryDrafts.entries.map((draft) => draft.id)).toEqual([entry.id]);

            const answer = deferred<boolean>();
            io.confirm.mockReturnValueOnce(answer.promise);
            button(language.recoveryDrafts.discard, row()).click();
            await settle();
            expect(io.confirm).toHaveBeenCalledWith(
                language.recoveryDrafts.discardConfirm(row().querySelector("h3")!.textContent!),
            );
            expect((await journal.listDrafts()).map((draft) => draft.id)).toEqual([entry.id]);
            answer.resolve(false);
            await settle();
            expect(drafts.recoveryDrafts.entries.map((draft) => draft.id)).toEqual([entry.id]);
            expect(target.textContent).toContain(language.resourceRecoveryDrafts);
            button(language.recoveryDrafts.discard, row()).click();
            await settle();
            expect(await journal.listDrafts()).toEqual([]);
            expect(drafts.recoveryDrafts.entries).toEqual([]);
            expect(target.querySelector("li")).toBeNull();
            // An empty list has nothing to review.
            expect(target.textContent).not.toContain(language.resourceRecoveryDrafts);
            expect(h.serverText()).toBe(before);
            expect(h.fake.batchCount()).toBe(0);
        },
    );

    it.each(["latest", "sent", "refused"] as const)(
        "applies the %s record text on the current revision after a further server change",
        async (layer) => {
            const original = h.fake.record("ui", "main")!;
            const text = (theme: string) => JSON.stringify({ ...plain(original.data), theme });
            const before = JSON.stringify({ set: { theme: original.data.theme } });
            const intent: RecordLayerValues["latest"] = {
                op: "update",
                baseRevision: original.revision,
                text: text("sent"),
                before,
            };
            const entry = await put({
                epoch: epoch(),
                scope: "record",
                target: recordTarget,
                layers: {
                    refused: { op: "update", text: text("refused"), before, reason: "conflict" },
                    ...(layer !== "refused" ? { sent: { ...intent, dispatched: true, inDoubt: true } } : {}),
                    ...(layer === "latest" ? { latest: { ...intent, text: text("latest") } } : {}),
                },
            });
            // A live update after the draft was listed moves the current copy again.
            const changed = { theme: "server changed again", lineHeight: 1.75 };
            h.fake.set("ui", "main", { ...plain(original.data), ...changed });
            const revision = h.fake.record("ui", "main")!.revision;
            h.sync.noteRemoteChanges({
                resources: [
                    {
                        kind: "ui",
                        id: "main",
                        revision,
                        patch: { baseRevision: original.revision, set: changed, remove: [] },
                    },
                ],
                chats: [],
                chatOrders: [],
            });
            expect(h.settings.ui.theme).toBe("server changed again");
            expect(await recovery.applyRecoveryDraft(entry)).toEqual({ skipped: [], superseded: true });
            h.fake.holdNextBatchResponse = true;
            const applying = applyConfirmed(entry);
            // Observe rejections immediately, and always release held I/O even if an assertion fails.
            void applying.catch(() => {});
            try {
                await settle();
                const ops = sentRecords().filter((op) => op.kind === "ui" && op.id === "main");
                expect(ops).toHaveLength(1);
                expect(ops[0].baseRevision).toBe(revision);
                // The normal adapter may send a field patch or the whole JSON record.
                expect(ops[0].patch?.set?.theme ?? ops[0].data?.theme).toBe(layer);
                expect(h.fake.releaseBatchResponse).not.toBeNull();
                expect(h.fake.record("ui", "main")!.data).toEqual({ ...JSON.parse(text(layer)), lineHeight: 1.75 });
                expect((await journal.listDrafts()).map((draft) => draft.id)).toEqual([entry.id]);
                expect(drafts.recoveryDrafts.entries.map((draft) => draft.id)).toEqual([entry.id]);
            } finally {
                h.fake.releaseBatchResponse?.();
                await applying.catch(() => {});
            }
            await applying;
            expect(await journal.listDrafts()).toEqual([]);
            expect(drafts.recoveryDrafts.entries).toEqual([]);
        },
    );

    it("applies only what a list draft's edit changed and names the item another device changed too", async () => {
        const ids = ["a", "b", "dropped", "contested"];
        h.collectionStore.setModules(ids.map((id) => moduleItem(id, "old")));
        await h.sync.flushResources();
        await conflictDraft(
            () => {
                h.collectionStore.updateModule("a", { description: "mine" });
                h.collectionStore.removeModule("dropped");
                h.collectionStore.removeModule("contested");
            },
            () => {
                const elsewhere = ids.map((id) => moduleItem(id, id === "dropped" ? "old" : "theirs"));
                h.fake.set("modules", "main", elsewhere);
            },
        );
        h.collectionStore.addModule(moduleItem("c", "added since"));
        await h.sync.flushResources();
        await render();

        const question = await applyInDialog();
        expect(savedModules()).toEqual([
            ["a", "mine"],
            ["b", "theirs"],
            ["c", "added since"],
        ]);
        const lost = ["Module a", language.recoveryDrafts.replacedRemoved("Module contested")];
        expect(question).toBe(
            language.recoveryDrafts.applyReplaceConfirm(language.refusedData.recordKinds.modules, lost),
        );
        expect(io.normal).toHaveBeenCalledExactlyOnceWith(language.recoveryDrafts.applied);
        expect(await journal.listDrafts()).toEqual([]);
    });

    it.each(["with", "without"])("keeps items added since when a draft %s its saved copy is applied", async (kind) => {
        h.collectionStore.setModules([moduleItem("a", "old"), moduleItem("b", "old")]);
        await h.sync.flushResources();
        const base = h.fake.record("modules", "main")!;
        const [a, b] = plain(base.data);
        const text = JSON.stringify([{ ...a, description: "mine" }, b]);
        const before = JSON.stringify({ changes: [{ id: "a", set: { description: "old" } }] });
        await put({
            epoch: epoch(),
            scope: "record",
            target: "modules\0main",
            layers: {
                latest: { op: "update", baseRevision: base.revision, text, ...(kind === "with" ? { before } : {}) },
            },
        });
        h.collectionStore.addModule(moduleItem("c", "added since"));
        await h.sync.flushResources();
        await render();

        const question = await applyInDialog();
        expect(savedModules()).toEqual([
            ["a", "mine"],
            ["b", "old"],
            ["c", "added since"],
        ]);
        // A draft of an older version cannot tell its edit from the rest: what differs is named.
        expect(question.includes("Module a")).toBe(kind === "without");
        expect(question).not.toContain("Module c");
        // Nor can it tell an item that was added since from one that was deleted.
        const kept = kind === "without" ? [language.recoveryDrafts.maybeDeleted(["Module c"])] : [];
        expect(io.normal).toHaveBeenCalledExactlyOnceWith([language.recoveryDrafts.applied, ...kept].join("\n\n"));
    });

    it("names the entries a list without ids loses to a draft, and counts the ones past the tenth", async () => {
        const book = (name: string) => ({ name, data: [] });
        h.settings.loreBook = [book("Shared")];
        await h.sync.flushResources();
        const base = h.fake.record("loreBook", "main")!;
        await put({
            epoch: epoch(),
            scope: "record",
            target: "loreBook\0main",
            layers: {
                latest: {
                    op: "update",
                    baseRevision: base.revision,
                    text: JSON.stringify([book("Mine"), book("Shared")]),
                },
            },
        });
        const added = Array.from({ length: 12 }, (_, index) => `Book ${index}`);
        h.settings.loreBook = [book("Shared"), ...added.map(book)];
        await h.sync.flushResources();
        await render();

        expect(await applyInDialog()).toBe(
            language.recoveryDrafts.applyReplaceConfirm(language.refusedData.recordKinds.loreBook, [
                ...added.slice(0, 10),
                language.recoveryDrafts.replacedMore(2),
            ]),
        );
        expect(h.fake.record("loreBook", "main")!.data).toMatchObject([{ name: "Mine" }, { name: "Shared" }]);
    });

    it("applies a sidebar order and keeps a character added since in the sidebar", async () => {
        const order = () => h.fake.record("characterOrder", "main")!.data as string[];
        const add = async (id: string) => {
            h.characterStore.addCharacter({ chaId: id, name: id, type: "character", chats: [] });
            await settleFlush(h.sync.flushResources());
        };
        for (const id of ["x", "y"]) await add(id);
        expect(order()).toEqual(["c", "x", "y"]);
        await conflictDraft(
            () => (h.settings.characterOrder = ["y", "c", "x"]),
            () => h.fake.set("characterOrder", "main", ["x", "y", "c"]),
        );
        await add("new");
        expect(order()).toEqual(["x", "y", "c", "new"]);
        await render();

        await applyInDialog();
        expect(order()).toEqual(["y", "c", "x", "new"]);
        expect(plain(h.settings.characterOrder)).toEqual(order());
        expect(await journal.listDrafts()).toEqual([]);
    });

    it("applies a card draft's own fields and keeps the fields another device changed", async () => {
        await conflictDraft(
            () => h.characterStore.updateCharacter("c", { desc: "mine", notes: "my note" }),
            () =>
                h.fake.set("characters", "c", {
                    ...plain(h.fake.record("characters", "c")!.data),
                    desc: "theirs",
                    firstMessage: "their greeting",
                }),
        );
        expect(h.characterStore.findCharacter("c")).toMatchObject({ desc: "theirs" });
        await render();

        const question = await applyInDialog();
        expect(h.fake.record("characters", "c")!.data).toMatchObject({
            desc: "mine",
            notes: "my note",
            firstMessage: "their greeting",
        });
        expect(question).toContain(language.description);
        expect(question).not.toContain(language.firstMessage);
    });

    it("puts a text back that was set back after a save whose answer was lost", async () => {
        const server = () => plain(h.fake.record("characters", "c")!.data);
        const saved = server();
        h.fake.dropNextBatchResponse = true;
        h.characterStore.updateCharacter("c", { desc: "tried" });
        const flushing = h.sync.flushResources();
        await advanceUntil(() => server().desc === "tried");
        h.characterStore.updateCharacter("c", { desc: saved.desc, notes: "my note" });
        h.fake.set("characters", "c", { ...server(), notes: "their note", firstMessage: "their greeting" });
        await settleFlush(flushing);
        await advanceUntil(() => drafts.recoveryDrafts.entries.length > 0);
        expect(h.characterStore.findCharacter("c")).toMatchObject({ desc: "tried", notes: "their note" });
        await render();

        const question = await applyInDialog();
        expect(server()).toMatchObject({ desc: saved.desc, notes: "my note", firstMessage: "their greeting" });
        for (const name of [language.description, language.firstMessage]) expect(question).not.toContain(name);
    });

    it("offers a text that was saved without an answer and then replaced elsewhere; edits typed since are saved", async () => {
        const server = () => plain(h.fake.record("characters", "c")!.data);
        h.fake.dropNextBatchResponse = true;
        h.characterStore.updateCharacter("c", { desc: "mine" });
        const flushing = h.sync.flushResources();
        await advanceUntil(() => server().desc === "mine");
        h.characterStore.updateCharacter("c", { notes: "my note" });
        h.fake.set("characters", "c", { ...server(), desc: "theirs" });
        await settleFlush(flushing);
        await advanceUntil(() => drafts.recoveryDrafts.entries.length > 0);
        expect(server()).toMatchObject({ desc: "theirs", notes: "my note" });
        // The notice leads to it.
        await render(true);
        button(language.recoveryDrafts.review).click();
        await settle();

        expect(await applyInDialog()).toBe(language.recoveryDrafts.applyReplaceConfirm("C", [language.description]));
        expect(server()).toMatchObject({ desc: "mine", notes: "my note" });
        expect(await journal.listDrafts()).toEqual([]);
    });

    it("asks again when another device changed something else after the question", async () => {
        const { getLabel } = await import("src/ts/setting/utils");
        const { getFullSettingsData } = await import("src/ts/setting/searchIndex");
        const label = (field: string) => getLabel(getFullSettingsData().find((item) => item.bindKey === field)!);
        h.collectionStore.updateSettings({ zoomsize: 100, lineHeight: 1.25 });
        await h.sync.flushResources();
        const saved = plain(h.fake.record("ui", "main")!.data);
        await put({
            epoch: epoch(),
            scope: "record",
            target: recordTarget,
            layers: {
                latest: {
                    op: "update",
                    baseRevision: h.fake.record("ui", "main")!.revision,
                    text: JSON.stringify({ ...saved, zoomsize: 90, lineHeight: 2 }),
                    before: JSON.stringify({ set: { zoomsize: 100, lineHeight: 1.25 } }),
                },
            },
        });
        await render();
        expect(row().querySelector("h3")!.textContent).toBe(language.refusedData.recordKinds.ui);
        io.confirm.mockImplementationOnce(async () => {
            h.fake.set("ui", "main", { ...saved, zoomsize: 120, lineHeight: 1.5 });
            await receive("ui");
            return true;
        });

        expect(await applyInDialog()).not.toContain(label("zoomsize"));
        expect(io.error).toHaveBeenCalledExactlyOnceWith(language.recoveryDrafts.superseded);
        expect(h.fake.record("ui", "main")!.data).toMatchObject({ zoomsize: 120, lineHeight: 1.5 });
        expect(await journal.listDrafts()).toHaveLength(1);

        const question = await applyInDialog();
        for (const field of ["zoomsize", "lineHeight"]) expect(question).toContain(label(field));
        expect(h.fake.record("ui", "main")!.data).toMatchObject({ zoomsize: 90, lineHeight: 2 });
        expect(await journal.listDrafts()).toEqual([]);
    });

    it("keeps the source draft when Apply's save response misses the deadline", async () => {
        const entry = await put(recordInput());
        const source = { id: entry.id, layers: entry.layers };
        await render();
        h.fake.holdNextBatchResponse = true;
        const apply = button(language.apply, row());
        apply.click();
        try {
            await settle();
            expect(h.fake.releaseBatchResponse).not.toBeNull();
            expect(h.record("ui").theme).toBe("recovered");
            expect(apply.disabled).toBe(true);

            await vi.advanceTimersByTimeAsync(30_000);
            await settle();
            expect(io.error).toHaveBeenCalledExactlyOnceWith(
                `${language.recoveryDrafts.failed}\nError: ${language.resourceSaveTimedOut}`,
            );
            expect(apply.disabled).toBe(false);
            expect(await journal.listDrafts()).toMatchObject([source]);
        } finally {
            h.fake.releaseBatchResponse?.();
            await h.sync.flushResources();
            await settle();
        }
        expect(await journal.listDrafts()).toMatchObject([source]);
        expect(button(language.apply, row()).disabled).toBe(false);
        expect(io.normal).not.toHaveBeenCalled();
    });

    it("checks a late save acknowledgement and keeps the edit made before the next Apply", async () => {
        const entry = await put(chatInput([{ op: "setText", id: "b", text: "Recovered B" }]));
        h.fake.holdNextBatchResponse = true;
        await render();
        button(language.apply, row()).click();
        await settle();
        expect(h.fake.releaseBatchResponse).not.toBeNull();
        expect(h.fake.texts("c", "k")[1]).toBe("Recovered B");

        await vi.advanceTimersByTimeAsync(30_000);
        await settle();
        expect(io.error).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(language.resourceSaveTimedOut));
        expect(await journal.listDrafts()).toMatchObject([{ id: entry.id, layers: entry.layers }]);
        expect(button(language.apply, row()).disabled).toBe(false);
        h.fake.releaseBatchResponse!();
        await h.sync.flushResources();
        expect(await journal.listDrafts()).toMatchObject([{ id: entry.id, layers: entry.layers }]);
        expect(io.normal).not.toHaveBeenCalled();

        h.chat.setMessageText(refK, "b", "New edit B");
        await h.sync.flushResources();
        expect(h.fake.texts("c", "k")[1]).toBe("New edit B");
        const beforeRetry = chatGroups().length;
        button(language.apply, row()).click();
        await settle();

        expect(h.fake.texts("c", "k")[1]).toBe("New edit B");
        expect(chatGroups()).toHaveLength(beforeRetry);
        expect(io.confirm).toHaveBeenCalledOnce();
        expect(io.normal).toHaveBeenCalledExactlyOnceWith(language.recoveryDrafts.applied);
        expect(await journal.listDrafts()).toEqual([]);
    });

    it("files a translation ignored by a late save acknowledgement", async () => {
        const translation = {
            op: "setTranslation",
            id: "a",
            translation: {
                text: "Recovered translation",
                sourceHash: translationSourceHash("A"),
                targetLanguage: "ko",
                translatedAt: 1,
                edited: true,
            },
        } satisfies ChatOp;
        const entry = await put(chatInput([translation, { op: "meta", set: { note: "Recovered note" } }]));
        h.fake.beforeNextBatch = () => {
            h.fake.chatBatch([
                {
                    characterId: "c",
                    chatId: "k",
                    baseRevision: h.fake.chat("c", "k")!.revision,
                    ops: [{ op: "setText", id: "a", text: "Edited source" }],
                },
            ]);
        };
        h.fake.holdNextBatchResponse = true;
        await render();
        button(language.apply, row()).click();
        await settle();
        expect(h.fake.releaseBatchResponse).not.toBeNull();
        expect(h.fake.chat("c", "k")!.data).toMatchObject({ note: "Recovered note" });

        await vi.advanceTimersByTimeAsync(30_000);
        await settle();
        expect(io.error).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(language.resourceSaveTimedOut));
        expect(await journal.listDrafts()).toMatchObject([{ id: entry.id, layers: entry.layers }]);
        h.fake.releaseBatchResponse!();
        await h.sync.flushResources();
        expect(h.chat.hydrateChat(h.fake.chat("c", "k")!)).toBe(true);
        const beforeRetry = chatGroups().length;

        button(language.apply, row()).click();
        await advanceUntil(() => io.normal.mock.calls.length > 0 || io.error.mock.calls.length > 1, 12);
        await settle();
        expect(io.normal).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(language.recoveryDrafts.skippedKept));
        expect(h.fake.chat("c", "k")!.data.message[0]).toEqual(m("a", "Edited source", "char"));
        expect(chatGroups()).toHaveLength(beforeRetry);
        await remainder(entry, [translation]);
    });

    it.each(["record", "order"])(
        "keeps a superseded %s draft and asks before sending it on a fresh Apply",
        async (kind) => {
            const character = h.fake.record("characters", "c")!;
            const order = h.fake.order("c")!;
            const description = "Recovered description";
            const intendedOrder = [...order.ids].reverse();
            const input: DraftInput =
                kind === "record"
                    ? {
                          epoch: epoch(),
                          scope: "record",
                          target: "characters\0c",
                          layers: {
                              latest: {
                                  op: "update",
                                  baseRevision: character.revision,
                                  text: JSON.stringify({ ...character.data, desc: description }),
                              },
                          },
                      }
                    : {
                          epoch: epoch(),
                          scope: "order",
                          target: "c",
                          layers: { latest: { baseRevision: order.revision, ids: intendedOrder } },
                      };
            const entry = await put(input);
            const saved = () => (kind === "record" ? h.record("characters", "c").desc : h.fake.order("c")!.ids);
            const intended = kind === "record" ? description : intendedOrder;
            const newer = kind === "record" ? "Newer local description" : order.ids;
            const baseline = saved();
            await render();
            io.signingUnavailable = true;
            button(language.apply, row()).click();
            await settle();
            await vi.advanceTimersByTimeAsync(30_000);
            await settle();
            expect(io.error).toHaveBeenCalledWith(expect.stringContaining(language.resourceSaveTimedOut));
            expect(h.fake.batchCount()).toBe(0);
            expect(saved()).toEqual(baseline);

            if (kind === "record") expect(h.characterStore.updateCharacter("c", { desc: newer })).toBe(true);
            else h.chat.reorderChats("c", order.ids);
            io.signingUnavailable = false;
            await settleFlush(h.sync.flushResources());
            expect(saved()).toEqual(newer);
            if (kind === "record") {
                expect(sentRecords().some((op) => (op.data?.desc ?? op.patch?.set?.desc) === description)).toBe(false);
            } else {
                expect(h.fake.batchBodies().flatMap((body) => body.chatOrders ?? [])).not.toContainEqual(
                    expect.objectContaining({ characterId: "c", ids: intendedOrder }),
                );
            }
            const beforeRetry = h.fake.batchCount();
            button(language.apply, row()).click();
            await settle();

            expect(await journal.listDrafts()).toMatchObject([{ id: entry.id, layers: entry.layers }]);
            expect(saved()).toEqual(newer);
            expect(h.fake.batchCount()).toBe(beforeRetry);
            expect(io.error).toHaveBeenLastCalledWith(language.recoveryDrafts.superseded);
            expect(io.confirm).toHaveBeenCalledOnce();
            expect(io.normal).not.toHaveBeenCalled();

            io.confirm.mockResolvedValueOnce(false);
            button(language.apply, row()).click();
            await settle();
            expect(io.confirm).toHaveBeenCalledTimes(2);
            expect(h.fake.batchCount()).toBe(beforeRetry);
            expect(saved()).toEqual(newer);

            button(language.apply, row()).click();
            await settle();
            expect(io.confirm).toHaveBeenCalledTimes(3);
            expect(saved()).toEqual(intended);
            expect(io.normal).toHaveBeenCalledExactlyOnceWith(language.recoveryDrafts.applied);
            expect(await journal.listDrafts()).toEqual([]);
        },
    );

    it("confirms applying chat operations by id on the current chat and keeps missing targets as a draft", async () => {
        const ops: ChatOp[] = [
            { op: "setText", id: "b", text: "Recovered B" },
            { op: "setText", id: "missing-message", text: "Cannot be placed" },
            { op: "append", anchor: { after: "c" }, messages: [m("draft-append", "New message")] },
        ];
        const entry = await put(chatInput(ops));
        h.fake.chatBatch([
            {
                characterId: "c",
                chatId: "k",
                baseRevision: h.fake.chat("c", "k")!.revision,
                ops: [{ op: "setText", id: "a", text: "Other tab's A" }],
            },
        ]);
        const current = h.fake.chat("c", "k")!;
        await h.chat.ensureChatLoaded(refK);
        expect(h.chat.hydrateChat(current)).toBe(true);
        await render();
        expect(row().querySelector("h3")!.textContent).toContain("K");
        expect(row().querySelector("h3")!.textContent).toContain("C");
        io.confirm.mockResolvedValueOnce(false);
        button(language.apply, row()).click();
        await settle();
        expect(h.fake.batchCount()).toBe(0);
        expect(drafts.recoveryDrafts.entries.map((draft) => draft.id)).toEqual([entry.id]);
        const answer = deferred<boolean>();
        io.confirm.mockReturnValueOnce(answer.promise);
        button(language.apply, row()).click();
        await settle();
        // Nothing tells what this edit of B replaced, so B is named.
        expect(io.confirm).toHaveBeenLastCalledWith(
            language.recoveryDrafts.applyReplaceConfirm(row().querySelector("h3")!.textContent!, [
                `${language.chatChangesRefused.messageText}: B`,
            ]),
        );
        expect(h.fake.batchCount()).toBe(0);
        const notified = deferred<void>();
        io.normal.mockImplementationOnce(() => notified.resolve());
        answer.resolve(true);
        await notified.promise;
        await settle();
        const groups = h.fake.batchBodies().flatMap((body) => body.chats ?? []);
        expect(groups).toHaveLength(1);
        expect(groups[0]).toMatchObject({
            characterId: "c",
            chatId: "k",
            baseRevision: current.revision,
            ops: [ops[0], ops[2]],
        });
        expect(groups[0].groupId).toBeTruthy();
        expect(groups[0].groupId).not.toBe("old-page-group");
        expect(groups[0].retry).not.toBe(true);
        expect(h.fake.texts("c", "k")).toEqual(["Other tab's A", "Recovered B", "C", "New message"]);
        expect(io.normal).toHaveBeenCalledWith(expect.stringContaining("missing-message"));
        expect(io.normal).toHaveBeenCalledWith(expect.stringContaining(language.recoveryDrafts.skipped));
        expect(io.normal).toHaveBeenCalledWith(expect.stringContaining(language.recoveryDrafts.skippedKept));
        const remaining = await journal.listDrafts();
        expect(remaining).toHaveLength(1);
        expect(remaining[0]).toMatchObject({
            scope: "chat",
            target: entry.target,
            epoch: entry.epoch,
            createdAt: entry.createdAt,
            layers: { pending: { value: { ops: [{ op: ops[1] }] } } },
        });
        expect(remaining[0].id).not.toBe(entry.id);
        expect(target.querySelectorAll("li")).toHaveLength(1);
    });

    it.each([
        { op: "setText", id: "missing", text: "Unplaced text" },
        { op: "setMessage", message: { chatId: "missing", role: "char", data: "Unplaced message" } },
        { op: "patchMessage", id: "missing", set: { saying: "Unplaced speaker" } },
        {
            op: "setTranslation",
            id: "missing",
            translation: {
                text: "번역",
                sourceHash: translationSourceHash("Missing"),
                targetLanguage: "ko",
                translatedAt: 1,
            },
        },
    ] satisfies ChatOp[])(
        "keeps a missing $op target without retaining successful edits or snapshot state",
        async (op) => {
            const input = chatInput([
                { op: "begin", id: "b", generationId: "old-generation" },
                { op: "setText", id: "b", text: "Saved B" },
                op,
            ]);
            input.createdAt = Date.now() - 60_000;
            input.changedAt = Date.now() - 3 * 86_400_000;
            input.layers.pending!.createSnapshot = plain(h.fake.chat("c", "k")!.data);
            const entry = await put(input);

            expect(await applyConfirmed(entry)).toEqual({ skipped: [`${op.op}: missing`], kept: true });
            expect(h.fake.texts("c", "k")).toEqual(["A", "Saved B", "C"]);
            await remainder(entry, [op]);
        },
    );

    it.each([
        { op: "patchMessage", id: "a", set: { saying: "Kept speaker" }, unset: ["saying"] },
        {
            op: "setTranslation",
            id: "a",
            translation: { text: "Kept translation", sourceHash: "", targetLanguage: "ko", translatedAt: 1 },
        },
    ] satisfies ChatOp[])("keeps a $op refused by the writer while saving independent edits", async (op) => {
        const entry = await put(chatInput([op, { op: "setText", id: "b", text: "Saved B" }]));

        expect(await applyConfirmed(entry)).toEqual({ skipped: [`${op.op}: a`], kept: true });
        expect(h.fake.chat("c", "k")!.data.message[0]).toEqual(m("a", "A", "char"));
        expect(h.fake.texts("c", "k")).toEqual(["A", "Saved B", "C"]);
        await remainder(entry, [op]);
    });

    it("keeps a translation whose source changed and can apply it once the source matches again", async () => {
        const op = {
            op: "setTranslation",
            id: "a",
            translation: {
                text: "Recovered translation",
                sourceHash: translationSourceHash("Earlier A"),
                targetLanguage: "ko",
                translatedAt: 1,
            },
        } satisfies ChatOp;
        const entry = await put(chatInput([op]));

        expect(await recovery.applyRecoveryDraft(entry)).toEqual({ skipped: ["setTranslation: a"], kept: true });
        expect(h.fake.chat("c", "k")!.data.message[0]).not.toHaveProperty("translation");
        const kept = await remainder(entry, [op]);
        h.chat.setMessageText(refK, "a", "Earlier A");
        await h.sync.flushResources();
        expect(await recovery.applyRecoveryDraft(kept)).toEqual({ skipped: [] });
        expect(h.fake.chat("c", "k")!.data.message[0].translation).toEqual(op.translation);
        expect(await journal.listDrafts()).toEqual([]);
    });

    it.each(["c", "missing-anchor"])(
        "keeps only conflicting or uninserted append rows in their original order after %s",
        async (after) => {
            const op = {
                op: "append",
                anchor: { after },
                messages: [m("new-1", "First"), m("b", "Conflicting B"), m("a", "A", "char"), m("new-2", "Last")],
            } satisfies ChatOp;
            const entry = await put(chatInput([op]));

            const result = await recovery.applyRecoveryDraft(entry);
            expect(result.kept).toBe(true);
            expect(result.skipped).toContain("append: b, a");
            expect(h.fake.texts("c", "k")).toEqual(after === "c" ? ["A", "B", "C", "First", "Last"] : ["A", "B", "C"]);
            const messages = after === "c" ? [op.messages[1]] : [op.messages[0], op.messages[1], op.messages[3]];
            await remainder(entry, [{ ...op, messages }]);
        },
    );

    describe("a chat field that holds a list of entries", () => {
        const lore = (id: string | undefined, content = id) => ({
            ...(id ? { id } : {}),
            key: "",
            secondkey: "",
            insertorder: 100,
            comment: "",
            content,
            mode: "normal",
            alwaysActive: false,
            selective: false,
        });
        const loreOverrides = {
            field: "loreOverrides",
            entry: (id: string, content?: string): unknown => ({ entry: lore(id, content), off: false }),
        };
        const lists = [
            { field: "localLore", entry: (id: string, content?: string): unknown => lore(id, content) },
            loreOverrides,
            { field: "bookmarks", entry: (id: string): unknown => id },
            { field: "modules", entry: (id: string): unknown => id },
        ];
        type MetaOp = Extract<ChatOp, { op: "meta" }>;
        /** Another device's lists, which this page received and the draft's edit never saw. */
        async function setOnServer(set: Record<string, unknown>) {
            await h.chat.ensureChatLoaded(refK);
            const baseRevision = h.fake.chat("c", "k")!.revision;
            h.fake.chatBatch([{ characterId: "c", chatId: "k", baseRevision, ops: [{ op: "meta", set } as MetaOp] }]);
            expect(h.chat.hydrateChat(h.fake.chat("c", "k")!)).toBe(true);
        }
        const stored = (field: string) => (h.fake.chat("c", "k")!.data as unknown as Record<string, unknown>)[field];
        async function apply(op: Omit<MetaOp, "op">, before?: Record<string, unknown>, layer = "pending") {
            const ops: ChatOp[] = [{ op: "meta", ...op } as MetaOp];
            const value = before && { value: before };
            const batch = { baseRevision: h.fake.chat("c", "k")!.revision, groupId: "old-page-group" };
            const layers: Record<string, unknown> = {
                pending: { ...batch, ops: ops.map((op) => ({ op, ...(value ? { before: value } : {}) })) },
                resend: { ...batch, ops, befores: [value], seq: 1, inDoubt: true },
                refused: { ops, befores: [value], create: false, delete: false, reason: "refused" },
            };
            const input = { epoch: epoch(), scope: "chat", target: "c\0k", layers: { [layer]: layers[layer] } };
            const entry = await put(input as DraftInput);
            // Without its earlier value a draft names what differs. With it, these changes replace nothing newer.
            return before ? recovery.applyRecoveryDraft(entry) : applyConfirmed(entry);
        }

        it("keeps an entry another device added while this one's edit was refused for it", async () => {
            const { field, entry } = loreOverrides;
            const entries = ["a", "b", "c", "d"].map((id) => entry(id, id.repeat(200)));
            await setOnServer({ [field]: entries });
            const baseRevision = h.fake.chat("c", "k")!.revision;
            const added = { op: "meta", set: { [field]: [...entries, entry("added there")] } } as MetaOp;
            h.fake.chatBatch([{ characterId: "c", chatId: "k", baseRevision, ops: [added] }]);
            h.chat.setChatMeta(refK, { [field]: [entry("a", "edited"), ...entries.slice(2)] });
            await h.sync.flushResources();
            expect(h.chat.findChat(refK)!.loreOverrides).toHaveLength(5);

            await vi.waitFor(async () => expect(await journal.listDrafts()).toHaveLength(1));
            const [draft] = await journal.listDrafts();
            expect(await recovery.applyRecoveryDraft(draft)).toEqual({ skipped: [] });
            expect(stored(field)).toEqual([entry("a", "edited"), ...entries.slice(2), entry("added there")]);
        });

        it.each([
            ...lists.map((list) => ({ ...list, layer: "pending" })),
            { ...loreOverrides, layer: "resend" },
            { ...loreOverrides, layer: "refused" },
        ])("applies to $field only what the draft's edit did ($layer)", async ({ field, entry, layer }) => {
            await setOnServer({
                [field]: [entry("a"), entry("b", "edited there"), entry("removed"), entry("added there")],
            });
            const result = await apply(
                { set: { [field]: [entry("a", "edited"), entry("b"), entry("added")] } },
                { [field]: [entry("a"), entry("b"), entry("removed"), entry("removed there")] },
                layer,
            );
            expect(result).toEqual({ skipped: [] });
            expect(stored(field)).toEqual([
                entry("a", "edited"),
                entry("b", "edited there"),
                entry("added there"),
                entry("added"),
            ]);
            expect(await journal.listDrafts()).toEqual([]);
        });

        it.each(lists)("keeps entries of $field that a draft without its earlier value does not know", async (list) => {
            const { field, entry } = list;
            await setOnServer({ [field]: [entry("a"), entry("b"), entry("added there")] });
            await apply({ set: { [field]: [entry("a", "edited"), entry("b")] } });
            expect(stored(field)).toEqual([entry("a", "edited"), entry("b"), entry("added there")]);
        });

        it("takes the draft's list as it is when nobody else changed it", async () => {
            const { field, entry } = loreOverrides;
            const before = { [field]: [entry("a"), entry("b")] };
            await setOnServer(before);
            await apply({ set: { [field]: [entry("a"), entry("added"), entry("b")] } }, before);
            expect(stored(field)).toEqual([entry("a"), entry("added"), entry("b")]);
        });

        it.each([true, false])("applies a new order before entries added since (earlier value: %s)", async (known) => {
            const { field, entry } = loreOverrides;
            const before = [entry("a"), entry("b"), entry("c")];
            await setOnServer({ [field]: [...before, entry("added there")] });
            const order = [entry("c"), entry("a"), entry("b")];
            await apply({ set: { [field]: order } }, known ? { [field]: before } : undefined);
            expect(stored(field)).toEqual([...order, entry("added there")]);
        });

        it("tells entries without an id apart by their content", async () => {
            const entries = (...contents: string[]) => contents.map((content) => lore(undefined, content));
            await setOnServer({ localLore: entries("one", "two", "two", "added there") });
            await apply(
                { set: { localLore: entries("one edited", "two") } },
                { localLore: entries("one", "two", "two") },
            );
            expect(stored("localLore")).toEqual(entries("two", "added there", "one edited"));
        });

        describe.each(["unsent", "on its way"] as const)("a change of entries without an id that was %s", (form) => {
            const castle = (content: string, more = {}) => ({
                ...lore(undefined, content),
                comment: "Castle",
                ...more,
            });
            const places = (comment = "Places") => ({ ...lore(undefined, ""), mode: "folder", key: "places", comment });
            const tower = lore(undefined, "tower");
            const inside = { folder: "places" };

            /** Applies a draft that changed `before` to `draft` on the list another device left as `there`. */
            async function merge(before: unknown[], draft: unknown[], there: unknown[]) {
                await setOnServer({ localLore: there });
                const input = chatInput([]);
                const { baseRevision, groupId } = input.layers.pending!;
                const held = { value: { localLore: before } };
                if (form === "unsent") {
                    input.layers.pending!.ops = [{ op: { op: "meta", set: { localLore: draft } }, before: held }];
                } else {
                    const patch = h.chat.lorePatch("localLore", before, draft)!;
                    const ops = [{ ...patch, ...expectationOf(patch, held) }];
                    input.layers = { resend: { ops, baseRevision, groupId, seq: 1, inDoubt: true } };
                }
                const entry = await put(input);
                const { units, names } = await recovery.recoveryDraftReplacements(entry);
                expect(await recovery.applyRecoveryDraft(entry, units)).toEqual({ skipped: [] });
                expect(await journal.listDrafts()).toEqual([]);
                return { lore: stored("localLore"), named: names };
            }

            it.each([
                { what: "an entry", before: castle("old"), draft: castle("edited"), there: castle("edited there") },
                {
                    what: "an entry, which each edit gave an id",
                    before: castle("old"),
                    draft: castle("edited", { id: "here" }),
                    there: castle("edited there", { id: "there" }),
                },
                { what: "a folder", before: places(), draft: places("Renamed"), there: places("Renamed there") },
            ])("keeps only the draft's version when both sides changed $what", async ({ before, draft, there }) => {
                expect(await merge([before, tower], [draft, tower], [there, tower])).toEqual({
                    lore: [draft, tower],
                    named: [`${language.chatChangesRefused.localLore}: ${there.comment}`],
                });
            });

            it("keeps an entry the draft deleted when it was changed since", async () => {
                const there = [castle("edited there"), tower];
                expect(await merge([castle("old"), tower], [tower], there)).toEqual({ lore: there, named: [] });
            });

            it("puts an entry at the top level when its folder is gone", async () => {
                const entries = [places(), castle("old", inside)];
                const edited = [places(), castle("edited", inside), tower];
                const { lore: merged } = await merge([...entries, tower], edited, [tower]);
                expect(merged).toHaveLength(2);
                expect(merged).toEqual(expect.arrayContaining([castle("edited"), tower]));
                const added = { ...lore("added there"), ...inside };
                expect(await merge(entries, [], [...entries, added])).toEqual({
                    lore: [lore("added there")],
                    named: [],
                });
            });
        });

        it("keeps the names of bookmarks added since", async () => {
            await setOnServer({ bookmarks: ["a", "b", "c"], bookmarkNames: { a: "A", b: "B", c: "added there" } });
            await apply(
                { set: { bookmarks: ["b"], bookmarkNames: { b: "B" } } },
                { bookmarks: ["a", "b"], bookmarkNames: { a: "A", b: "B" } },
            );
            expect(stored("bookmarks")).toEqual(["b", "c"]);
            expect(stored("bookmarkNames")).toEqual({ b: "B", c: "added there" });
        });

        it("removes from a cleared list only the entries the draft knew", async () => {
            const { field, entry } = loreOverrides;
            const before = { [field]: [entry("a"), entry("b")] };
            await setOnServer({ [field]: [entry("a"), entry("b"), entry("added there")] });
            await apply({ unset: [field] }, before);
            expect(stored(field)).toEqual([entry("added there")]);
            // Which entries the edit knew is lost: the list stays, and Apply says so.
            expect(await apply({ unset: [field] })).toEqual({ skipped: [`meta: ${field}`] });
            expect(stored(field)).toEqual([entry("added there")]);

            await setOnServer(before);
            await apply({ unset: [field] }, before);
            expect(h.fake.chat("c", "k")!.data).not.toHaveProperty(field);
        });
    });

    it.each(["written", "failed"] as const)(
        "retains an Apply edit reported missing by the server when filing is %s",
        async (filing) => {
            const op = { op: "setText", id: "b", text: "Keep the lost edit" } satisfies ChatOp;
            const guarded = {
                ...op,
                expectBaseHash: textHash("B"),
                expectBaseLength: 1,
                expectCandidateId: null,
            };
            const entry = await put(chatInput([op]));
            const baseRevision = h.fake.chat("c", "k")!.revision;
            await h.chat.ensureChatLoaded(refK);
            // The target exists during Apply, then another tab removes it before the batch reaches the server.
            h.fake.beforeNextBatch = () => {
                h.fake.chatBatch([
                    {
                        characterId: "c",
                        chatId: "k",
                        baseRevision: h.fake.chat("c", "k")!.revision,
                        ops: [{ op: "remove", ids: ["b"] }],
                    },
                ]);
            };
            const ack = vi.spyOn(h.chat, "ackChatWork");
            const putDraft = vi.spyOn(journal, "putDraft");
            if (filing === "failed") putDraft.mockResolvedValue(null);
            const applying = applyConfirmed(entry);
            if (filing === "written") {
                expect(await applying).toEqual({ skipped: ["setText: b"], kept: true });
                await remainder(entry, [guarded], "k", baseRevision);
            } else {
                await expect(applying).rejects.toThrow(language.recoveryDrafts.appliedNotFiled("setText: b"));
                expect(await journal.listDrafts()).toMatchObject([{ id: entry.id, layers: entry.layers }]);
                expect(drafts.recoveryDrafts.entries).toMatchObject([{ id: entry.id, layers: entry.layers }]);
            }
            expect(chatGroups()).toMatchObject([{ ops: [guarded] }]);
            expect(ack).toHaveBeenCalledWith(
                expect.anything(),
                [expect.objectContaining({ targets: ["missing"] })],
                expect.anything(),
            );
            // Apply alone owns this remainder; ackChatWork must not file a second conflict draft.
            expect(putDraft).toHaveBeenCalledOnce();
            expect(await journal.listDrafts()).toHaveLength(1);
        },
    );

    it("retains a pure whole-chat replacement and reports skipped content without an applied notice", async () => {
        const entry = await put(chatInput([{ op: "replace", chat: snapshot() }]));
        const source = await journal.listDrafts();
        expect(await recovery.applyRecoveryDraft(entry)).toEqual({ skipped: ["replace"], kept: true, applied: false });
        expect(h.fake.batchCount()).toBe(0);
        expect(await journal.listDrafts()).toEqual(source);
        expect(drafts.recoveryDrafts.entries).toEqual([entry]);
        await render();
        const notified = deferred<void>();
        io.normal.mockImplementationOnce(() => notified.resolve());
        button(language.apply, row()).click();
        await notified.promise;
        await settle();
        expect(io.normal).toHaveBeenCalledExactlyOnceWith(
            `${language.recoveryDrafts.skipped}\nreplace\n\n${language.recoveryDrafts.skippedKept}`,
        );
        expect(io.normal.mock.calls[0][0]).not.toContain(language.recoveryDrafts.applied);
        expect(h.fake.batchCount()).toBe(0);
        expect(await journal.listDrafts()).toEqual(source);
        expect(drafts.recoveryDrafts.entries).toEqual([entry]);
    });

    it("keeps the copy of a chat that names no edit while the server has another one", async () => {
        const input = chatInput([]);
        input.layers.pending!.createSnapshot = { ...plain(h.fake.chat("c", "k")!.data), note: "Only here" };
        const entry = await put(input);
        expect(await recovery.applyRecoveryDraft(entry)).toEqual({ skipped: ["create"], kept: true, applied: false });
        expect(h.fake.batchCount()).toBe(0);
        expect(drafts.recoveryDrafts.entries).toEqual([entry]);
    });

    it("durably files a conflicting replacement before deleting the source after a by-id edit saves", async () => {
        const replace = { op: "replace", chat: snapshot() } satisfies ChatOp;
        const edit = { op: "setText", id: "b", text: "Saved alongside replacement" } satisfies ChatOp;
        const entry = await put(chatInput([replace, edit]));
        const remove = journal.removeDraft.bind(journal);
        const deletion = vi.spyOn(journal, "removeDraft").mockImplementation(async (id) => {
            expect(id).toBe(entry.id);
            const durable = await journal.listDrafts();
            expect(durable).toHaveLength(2);
            expect(durable).toContainEqual(expect.objectContaining({ id: entry.id }));
            expect(durable.find((draft) => draft.id !== entry.id)).toMatchObject({
                scope: "chat",
                layers: { pending: { value: { ops: [{ op: replace }] } } },
            });
            return remove(id);
        });
        expect(await applyConfirmed(entry)).toEqual({ skipped: ["replace"], kept: true });
        expect(deletion).toHaveBeenCalledOnce();
        expect(chatGroups()).toMatchObject([{ ops: [edit] }]);
        expect(h.fake.texts("c", "k")).toEqual(["A", edit.text, "C"]);
        await remainder(entry, [replace]);
    });

    it("excludes landed appends and deliberate skips from the retained content", async () => {
        const missing = { op: "setText", id: "missing", text: "Keep only this" } satisfies ChatOp;
        const entry = await put(
            chatInput([
                { op: "begin", id: "a", generationId: "old-generation" },
                {
                    op: "selectCandidate",
                    messageId: "a",
                    candidateId: "old-candidate",
                    expect: { candidatesRevision: 0 },
                },
                { op: "create", chat: snapshot() },
                { op: "delete" },
                { op: "remove", ids: ["already-removed"] },
                { op: "append", anchor: { end: true }, messages: [m("a", "A", "char")] },
                missing,
            ]),
        );

        expect(await recovery.applyRecoveryDraft(entry)).toEqual({
            skipped: [
                "selectCandidate: a",
                "create",
                "delete",
                "remove: already-removed",
                "append: a",
                "setText: missing",
            ],
            kept: true,
        });
        expect(h.fake.texts("c", "k")).toEqual(["A", "B", "C"]);
        expect(h.fake.batchCount()).toBe(0);
        await remainder(entry, [missing]);
    });

    it("files refused metadata separately from HypaV3 memory and saves the other edits", async () => {
        h.chat.setChatMeta({ chaId: "c", chatId: "k" }, { memoryMode: "structuredMemory" });
        await h.sync.flushResources();
        const hypaV3Data = { summaries: [{ text: "Recovered memory", chatMemos: ["a"], isImportant: false }] };
        const entry = await put(
            chatInput([
                { op: "meta", set: { id: "cannot-change-id", note: "Recovered note", hypaV3Data } },
                { op: "setText", id: "b", text: "Saved B" },
            ]),
        );

        expect(await applyConfirmed(entry)).toEqual({
            skipped: ["meta: id, note"],
            kept: true,
            memoryKept: "filed",
        });
        expect(h.fake.chat("c", "k")!.data).toMatchObject({ id: "k", note: "" });
        expect(h.fake.texts("c", "k")).toEqual(["A", "Saved B", "C"]);
        expect(h.fake.chat("c", "k")!.data).not.toHaveProperty("hypaV3Data");
        const rows = await journal.listDrafts();
        expect(rows).toHaveLength(2);
        for (const kept of rows) {
            expect(kept.id).not.toBe(entry.id);
            expect(kept).toMatchObject({ target: entry.target, epoch: entry.epoch, createdAt: entry.createdAt });
        }
        const payloads = rows.map((row) => {
            if (row.scope !== "chat") throw new Error("Missing chat draft");
            expect(Object.keys(row.layers)).toEqual(["pending"]);
            expect(row.layers.pending!.value).not.toHaveProperty("createSnapshot");
            return row.layers.pending!.value.ops;
        });
        const memoryOps = [{ op: { op: "meta", set: { hypaV3Data } } }];
        expect(payloads).toEqual(
            expect.arrayContaining([
                memoryOps,
                [{ op: { op: "meta", set: { id: "cannot-change-id", note: "Recovered note" }, unset: [] } }],
            ]),
        );
        const memoryDraft = rows[payloads.findIndex((ops) => JSON.stringify(ops) === JSON.stringify(memoryOps))];
        expect(recovery.recoveryDraftDetails(memoryDraft).canApply).toBe(true);
        h.chat.setChatMeta({ chaId: "c", chatId: "k" }, { memoryMode: "hypaV3" });
        await h.sync.flushResources();
        expect(await recovery.applyRecoveryDraft(memoryDraft)).toEqual({ skipped: [] });
        expect(h.fake.chat("c", "k")!.data.hypaV3Data).toEqual(hypaV3Data);
        expect(await journal.listDrafts()).toHaveLength(1);
    });

    it.each(["ko", "de"] as const)(
        "exports and reapplies an ops-only remainder against its recreated chat (%s)",
        async (locale) => {
            const lang = await import("src/lang");
            await lang.changeLanguage(locale);
            language = lang.language;
            const notice = language.recoveryDrafts.skippedKept;
            const missing = { op: "setText", id: "missing", text: "Recovered missing reply" } satisfies ChatOp;
            const input = chatInput(
                [
                    { op: "create", chat: snapshot() },
                    { op: "begin", id: "snapshot-message", generationId: "old-generation" },
                    { op: "setText", id: "snapshot-message", text: "Saved snapshot edit" },
                    missing,
                ],
                "gone",
            );
            input.createdAt = Date.now() - 60_000;
            const entry = await put(input);
            await render();
            const notified = deferred<void>();
            io.normal.mockImplementationOnce(() => notified.resolve());
            button(language.apply, row()).click();
            await notified.promise;
            await settle();

            expect(io.normal).toHaveBeenCalledWith(expect.stringContaining(notice));
            expect(h.fake.texts("c", entry.id)).toEqual(["Saved snapshot edit"]);
            const kept = await remainder(entry, [missing], entry.id);
            expect(recovery.recoveryDraftDetails(kept)).toMatchObject({ canApply: true, blocked: false });
            expect(row().querySelector("time")!.getAttribute("datetime")).toBe(new Date(entry.createdAt).toISOString());
            button(language.export, row()).click();
            await settle();
            expect(JSON.parse(io.download.mock.calls[0][1] as string).drafts).toEqual([{ ...kept, otherEpoch: false }]);
            expect(await journal.listDrafts()).toEqual([kept]);

            h.chat.appendMessage({ chaId: "c", chatId: entry.id }, m("missing", "Restored target"));
            await h.sync.flushResources();
            const reapplied = deferred<void>();
            io.normal.mockImplementationOnce(() => reapplied.resolve());
            button(language.apply, row()).click();
            await reapplied.promise;
            await settle();
            expect(io.error).not.toHaveBeenCalled();
            expect(h.fake.texts("c", entry.id)).toEqual(["Saved snapshot edit", "Recovered missing reply"]);
            expect(h.fake.order("c")!.ids).toEqual(["k", "j", entry.id]);
            expect(await journal.listDrafts()).toEqual([]);
            expect(target.querySelector("li")).toBeNull();
        },
    );

    it.each(["null", "throw"])(
        "names what only the saved source still holds when filing returns %s",
        async (outcome) => {
            const entry = await put(
                chatInput([
                    { op: "setText", id: "b", text: "Saved B" },
                    { op: "setText", id: "missing", text: "Unplaced" },
                ]),
            );
            const filing = vi.spyOn(journal, "putDraft");
            if (outcome === "null") filing.mockResolvedValueOnce(null);
            else
                filing.mockImplementationOnce(async () => {
                    // The list cannot be read again either, which must not hide what the person has to know.
                    vi.spyOn(journal, "listDrafts").mockRejectedValueOnce(new Error("IndexedDB unavailable"));
                    throw new Error("IndexedDB unavailable");
                });
            h.fake.holdNextBatchResponse = true;
            const reason = language.recoveryDrafts.appliedNotFiled("setText: missing");
            const applying = applyConfirmed(entry);
            const result = expect(applying).rejects.toThrow(reason);
            try {
                await settle();
                expect(h.fake.releaseBatchResponse).not.toBeNull();
                expect(h.fake.texts("c", "k")).toEqual(["A", "Saved B", "C"]);
                expect(filing).not.toHaveBeenCalled();
                expect(await journal.listDrafts()).toMatchObject([{ id: entry.id, layers: entry.layers }]);
            } finally {
                h.fake.releaseBatchResponse?.();
                await result;
            }

            expect(await journal.listDrafts()).toMatchObject([{ id: entry.id, layers: entry.layers }]);
            expect(recovery.recoveryDraftDetails(entry)).toMatchObject({ canApply: false, reason });
            await render();
            expect(row().textContent).toContain(reason);
            expect(row().textContent).not.toContain(language.recoveryDrafts.appliedNotRemoved);
            expect([...row().querySelectorAll("button")].some((node) => node.textContent === language.apply)).toBe(
                false,
            );
            const batches = h.fake.batchCount();
            await expect(recovery.applyRecoveryDraft(entry)).rejects.toThrow(reason);
            expect(h.fake.batchCount()).toBe(batches);
            button(language.export, row()).click();
            await settle();
            expect(JSON.parse(io.download.mock.calls[0][1] as string).drafts).toEqual([entry]);
        },
    );

    it("keeps both the saved source and narrowed content when source deletion fails", async () => {
        const missing = { op: "setText", id: "missing", text: "Unplaced" } satisfies ChatOp;
        const entry = await put(chatInput([{ op: "setText", id: "b", text: "Saved B" }, missing]));
        vi.spyOn(journal, "removeDraft").mockResolvedValueOnce(false);

        await expect(applyConfirmed(entry)).rejects.toThrow(language.recoveryDrafts.appliedNotRemoved);
        expect(h.fake.texts("c", "k")).toEqual(["A", "Saved B", "C"]);
        const rows = await journal.listDrafts();
        expect(rows).toHaveLength(2);
        expect(rows).toContainEqual(expect.objectContaining({ id: entry.id, layers: entry.layers }));
        const kept = rows.find((row) => row.id !== entry.id)!;
        expect(kept).toMatchObject({
            target: entry.target,
            createdAt: entry.createdAt,
            layers: { pending: { value: { ops: [{ op: missing }] } } },
        });
        // The new entry is listed at once, beside the old one.
        expect(drafts.recoveryDrafts.entries).toHaveLength(2);
        expect(drafts.recoveryDrafts.entries).toContainEqual(expect.objectContaining({ id: kept.id }));
        expect(recovery.recoveryDraftDetails(entry)).toMatchObject({
            canApply: false,
            reason: language.recoveryDrafts.appliedNotRemoved,
        });
        expect(recovery.recoveryDraftDetails(kept).canApply).toBe(true);
    });

    it("retains the full source before filing when saving fails, then narrows it after a successful retry", async () => {
        const missing = { op: "setText", id: "missing", text: "Unplaced" } satisfies ChatOp;
        const entry = await put(chatInput([{ op: "setText", id: "b", text: "Saved B" }, missing]));
        const filing = vi.spyOn(journal, "putDraft");
        h.fake.failNext = { status: 503, times: 1, match: batchPath };
        holdResend("failed");

        await expectApplyTimeout(entry);
        expect(h.fake.texts("c", "k")).toEqual(["A", "B", "C"]);
        expect(await journal.listDrafts()).toMatchObject([{ id: entry.id, layers: entry.layers }]);
        expect(filing).not.toHaveBeenCalled();
        expect(recovery.recoveryDraftDetails(entry).canApply).toBe(true);
        h.fake.releaseBatch!();
        await settle();
        expect(await recovery.applyRecoveryDraft(entry)).toEqual({ skipped: ["setText: missing"], kept: true });
        expect(h.fake.texts("c", "k")).toEqual(["A", "Saved B", "C"]);
        await remainder(entry, [missing]);
    });

    it("replays recovered deletions without asking and preserves only a recorded retraction mark", async () => {
        h.chat.setChatMeta({ chaId: "c", chatId: "k" }, { memoryMode: "structuredMemory" });
        await h.sync.flushResources();
        for (const retract of [undefined, true] as const) {
            const id = retract ? "b" : "a";
            const mark = retract ? { retract } : {};
            const op = { op: "remove" as const, ids: [id], ...mark };
            const entry = await put(chatInput([op]));
            const fetch = vi.spyOn(h.fake, "fetch");
            const before = h.fake.batchBodies().length;
            expect(await applyConfirmed(entry)).toEqual({ skipped: [] });
            expect(
                h.fake
                    .batchBodies()
                    .slice(before)
                    .flatMap((body) => body.chats ?? [])
                    .flatMap((group) => group.ops),
            ).toEqual([{ ...expectedRemoval(id, id.toUpperCase()), ...mark }]);
            expect(h.fake.chat("c", "k")!.data.message.some((message) => message.chatId === id)).toBe(false);
            expect(fetch.mock.calls.some(([path]) => path.includes("/coverage"))).toBe(false);
            expect(io.confirm).not.toHaveBeenCalled();
            expect(await journal.listDrafts()).toEqual([]);
            fetch.mockRestore();
        }
    });

    it("deletes a message of a recovered delete only while it holds the text the delete was made on", async () => {
        h.chat.setMessageText(refK, "a", "Written since");
        await h.sync.flushResources();
        const input = chatInput([]);
        input.layers.pending!.ops = [m("a", "A", "char"), m("b", "B")].map((row) => ({
            op: { op: "remove", ids: [row.chatId] },
            before: { value: row },
        }));
        const entry = await put(input);

        expect(await recovery.applyRecoveryDraft(entry)).toEqual({ skipped: ["remove: a"] });
        expect(h.fake.texts("c", "k")).toEqual(["Written since", "C"]);
        expect(await journal.listDrafts()).toEqual([]);
    });

    describe("an edit of a reply whose other reroll is shown now", () => {
        const long = "Long reply. ".repeat(40);
        const reroll = (id: string, data: string) => ({ id, data });
        const reply = () => h.fake.chat("c", "k")!.data.message.find((message) => message.chatId === "c")!;
        const elsewhere = (...ops: ChatOp[]) =>
            h.fake.chatBatch([{ characterId: "c", chatId: "k", baseRevision: h.fake.chat("c", "k")!.revision, ops }]);
        /** What another device's reroll leaves: the reply as it was becomes the first of two, the new one is shown. */
        const rerolled = (first: string, second = "Rerolled there") =>
            elsewhere({
                op: "patchMessage",
                id: "c",
                set: { data: second, candidates: [reroll("first", first), reroll("second", second)], selected: 1 },
            });
        const receiveChat = () => h.chat.acceptRemoteChat(h.fake.chat("c", "k")!);
        const switchTo = async (id: string) => {
            h.chat.selectCandidate(refK, "c", id);
            await h.sync.flushResources();
            expect(reply().candidates![reply().selected!].id).toBe(id);
        };
        const hint = () => language.recoveryDrafts.skippedReroll;
        const notice = () => io.normal.mock.lastCall![0];

        it.each([
            ["a text edit", "C", (text: string) => h.chat.setMessageText(refK, "c", text)],
            ["an edit of a long text", long, (text: string) => h.chat.setMessageText(refK, "c", text)],
            ["a rewrite by a plugin", "C", (text: string) => h.chat.patchMessage(refK, "c", { data: text })],
        ])("keeps %s until its own reroll is shown again", async (_kind, before, edit) => {
            elsewhere({ op: "setText", id: "c", text: before });
            receiveChat();
            const edited = `${before} and mine`;
            await conflictDraft(
                () => edit(edited),
                () => rerolled(before),
            );
            const shown = structuredClone(reply());
            const [draft] = await journal.listDrafts();
            await render();

            await applyInDialog();
            expect(reply()).toEqual(shown);
            expect(notice()).toContain(language.recoveryDrafts.skipped);
            expect(notice()).toContain(hint());
            expect(notice()).not.toContain(language.recoveryDrafts.applied);
            expect(await journal.listDrafts()).toEqual([draft]);

            await switchTo("first");
            await applyInDialog();
            expect(notice()).toBe(language.recoveryDrafts.applied);
            expect(reply()).toMatchObject({ data: edited, selected: 0, candidates: [{}, shown.candidates![1]] });
            expect(await journal.listDrafts()).toEqual([]);
        });

        it("saves the draft's other edits and keeps the two it made of that reroll, one on top of the other", async () => {
            rerolled("C");
            receiveChat();
            const input = chatInput([]);
            const rewrite = (before: string, data: string) => ({
                op: { op: "patchMessage" as const, id: "c", set: { data } },
                before: { value: { data: before } },
            });
            input.layers.pending!.ops = [
                rewrite("C", "C, mine"),
                { op: { op: "setText", id: "b", text: "B, mine" } },
                rewrite("C, mine", "C, mine again"),
            ];
            const entry = await put(input);

            expect(await applyConfirmed(entry)).toEqual({
                skipped: ["patchMessage: c", "patchMessage: c"],
                kept: true,
                otherReroll: true,
            });
            expect(h.fake.texts("c", "k")).toEqual(["A", "B, mine", "Rerolled there"]);
            const kept = await remainder(entry, [
                expectedTextPatch("c", "C", { data: "C, mine" }),
                expectedTextPatch("c", "C, mine", { data: "C, mine again" }),
            ]);

            await switchTo("first");
            expect(await recovery.applyRecoveryDraft(kept)).toEqual({ skipped: [] });
            expect(reply()).toMatchObject({ data: "C, mine again", selected: 0 });
        });

        const twins = [reroll("first", "C"), reroll("second", "C")];
        it.each([
            ["keeps an edit that names the hidden one of two equal texts", { expectCandidateId: "first" }],
            ["keeps a whole row that shows the hidden one", { candidates: twins, selected: 0 }],
            ["applies an edit of an older version, which names no reroll", {}],
        ])("%s", async (kind, fields) => {
            rerolled("C", "C");
            receiveChat();
            const op: ChatOp =
                "candidates" in fields
                    ? { op: "setMessage", message: { ...m("c", "Mine", "char"), ...fields } }
                    : { op: "setText", id: "c", text: "Mine", ...fields };
            const entry = await put(chatInput([op]));
            const keeps = kind.startsWith("keeps");
            expect(await applyConfirmed(entry)).toEqual(
                keeps ? { skipped: [`${op.op}: c`], kept: true, otherReroll: true, applied: false } : { skipped: [] },
            );
            expect(reply()).toMatchObject({ data: keeps ? "C" : "Mine", selected: 1, candidates: twins });
            expect(await journal.listDrafts()).toHaveLength(keeps ? 1 : 0);
        });
    });

    it("restores a gone chat's snapshot under a new id", async () => {
        const input = chatInput([], "gone");
        input.layers.pending!.createSnapshot = snapshot();
        const entry = await put(input);
        await recovery.applyRecoveryDraft(entry);
        const groups = h.fake.batchBodies().flatMap((body) => body.chats ?? []);
        expect(groups).toHaveLength(1);
        expect(groups[0]).toMatchObject({ characterId: "c", baseRevision: null });
        expect(groups[0].chatId).toBeTruthy();
        expect(groups[0].chatId).not.toBe("gone");
        expect(groups[0].ops).toEqual([
            expect.objectContaining({
                op: "create",
                chat: expect.objectContaining({ ...snapshot(), id: groups[0].chatId }),
            }),
        ]);
        expect(h.fake.chat("c", "gone")).toBeNull();
        expect(h.fake.chat("c", groups[0].chatId)!.data).toMatchObject({ ...snapshot(), id: groups[0].chatId });
        expect(await journal.listDrafts()).toEqual([]);
        expect(drafts.recoveryDrafts.entries).toEqual([]);
    });

    it("applies chat order while dropping deleted ids and appending current chats absent from the vector", async () => {
        const revision = h.fake.order("c")!.revision;
        const ids = ["deleted-chat", "j"];
        const older = "old-order-revision";
        const draft = (layers: Extract<DraftInput, { scope: "order" }>["layers"]) =>
            put({ epoch: epoch(), scope: "order", target: "c", layers });
        // Made on the order held now, the same as that one, or after an own earlier one that landed without an answer.
        for (const layers of [
            { latest: { baseRevision: revision, ids } },
            { latest: { baseRevision: older, ids: ["k", "deleted-chat", "j"] } },
            { latest: { baseRevision: older, ids }, sent: { baseRevision: older, ids: ["k", "j"] } },
        ]) {
            const unchanged = await draft(layers);
            expect((await recovery.recoveryDraftReplacements(unchanged)).names).toEqual([]);
            await journal.removeDraft(unchanged.id);
        }
        // Another device reordered the chats since the edit: the question names the order it loses.
        const entry = await draft({ latest: { baseRevision: older, ids } });
        const { units, names } = await recovery.recoveryDraftReplacements(entry);
        expect(names).toEqual([language.recoveryDrafts.replacedOrder]);
        expect(await recovery.applyRecoveryDraft(entry)).toEqual({ skipped: [], superseded: true });
        expect(h.fake.batchCount()).toBe(0);
        await recovery.applyRecoveryDraft(entry, units);
        const orders = h.fake.batchBodies().flatMap((body) => body.chatOrders ?? []);
        expect(orders).toEqual([{ characterId: "c", baseRevision: revision, ids: ["j", "k"] }]);
        expect(h.fake.order("c")!.ids).toEqual(["j", "k"]);
        expect(await journal.listDrafts()).toEqual([]);
        expect(drafts.recoveryDrafts.entries).toEqual([]);
    });

    it("keeps a chat draft after a lost save answer and never duplicates an append when applied again", async () => {
        const entry = await put(
            chatInput([{ op: "append", anchor: { end: true }, messages: [m("stable-append-id", "Only once")] }]),
        );
        const base = h.fake.chat("c", "k")!.revision;
        holdResend("lost");
        await expectApplyTimeout(entry);
        expect((await journal.listDrafts()).map((draft) => draft.id)).toEqual([entry.id]);
        expect(drafts.recoveryDrafts.entries.map((draft) => draft.id)).toEqual([entry.id]);
        const first = h.fake.batchBodies().flatMap((body) => body.chats ?? [])[0];
        expect(first).toMatchObject({
            baseRevision: base,
            ops: [{ op: "append", anchor: { end: true }, messages: [m("stable-append-id", "Only once")] }],
        });
        expect(first.groupId).not.toBe("old-page-group");
        // The held resend lands as the duplicate it is; Apply again then appends nothing more.
        h.fake.releaseBatch!();
        await settle();
        await recovery.applyRecoveryDraft(entry);
        const appended = h.fake.chat("c", "k")!.data.message.filter((message) => message.chatId === "stable-append-id");
        expect(appended.map((message) => message.data)).toEqual(["Only once"]);
        expect(await journal.listDrafts()).toEqual([]);
        expect(drafts.recoveryDrafts.entries).toEqual([]);
    });

    it("retries Apply in the dialog after a lost create answer without duplicating the recovered chat", async () => {
        const input = chatInput([], "gone");
        input.layers.pending!.createSnapshot = snapshot();
        const entry = await put(input);
        await render();
        holdResend("lost");
        button(language.apply, row()).click();
        // The answer is lost and the resend unanswered: the dialog reports the Apply's save deadline.
        await advanceUntil(() => io.error.mock.calls.length > 0);
        await settle();
        expect(io.error).toHaveBeenCalledTimes(1);
        expect(h.fake.releaseBatch).not.toBeNull();
        expect((await journal.listDrafts()).map((draft) => draft.id)).toEqual([entry.id]);
        const recoveredIds = h.fake.order("c")!.ids.filter((id) => !["k", "j"].includes(id));
        expect(recoveredIds).toHaveLength(1);
        expect(h.fake.texts("c", recoveredIds[0])).toEqual(["Saved snapshot text"]);

        h.fake.releaseBatch!();
        await settle();
        button(language.apply, row()).click();
        await settle();
        expect(io.confirm).toHaveBeenCalledTimes(1);
        expect(io.error).toHaveBeenCalledTimes(1);
        expect(h.fake.order("c")!.ids.filter((id) => !["k", "j"].includes(id))).toEqual(recoveredIds);
        expect(h.fake.texts("c", recoveredIds[0])).toEqual(["Saved snapshot text"]);
        expect(await journal.listDrafts()).toEqual([]);
        expect(drafts.recoveryDrafts.entries).toEqual([]);
        expect(target.querySelector("li")).toBeNull();
    });

    it.each(["conflict", "refusal"])("keeps the record draft after a save %s", async (outcome) => {
        const entry = await put(recordInput());
        if (outcome === "conflict") {
            h.fake.beforeNextBatch = () => {
                h.fake.set("ui", "main", {
                    ...plain(h.fake.record("ui", "main")!.data),
                    theme: "conflicting server copy",
                });
            };
        } else h.fake.failNext = { status: 413, times: 1, match: batchPath };
        await expect(recovery.applyRecoveryDraft(entry)).rejects.toThrow();
        expect((await journal.listDrafts()).map((draft) => draft.id)).toEqual([entry.id]);
        expect(drafts.recoveryDrafts.entries.map((draft) => draft.id)).toEqual([entry.id]);
        expect(h.fake.record("ui", "main")!.data.theme).not.toBe("recovered");
        if (outcome === "conflict") {
            await applyConfirmed(entry);
            expect(h.fake.record("ui", "main")!.data.theme).toBe("recovered");
            // The applied draft is gone; the first Apply's conflict kept its dropped text as a draft of its own.
            const left = await journal.listDrafts();
            expect(left).toEqual([expect.objectContaining({ scope: "record", target: "ui\0main" })]);
            expect(left[0].id).not.toBe(entry.id);
            const kept = Object.values(left[0].layers)[0] as { value: { text: string } };
            expect(JSON.parse(kept.value.text).theme).toBe("recovered");
        }
    });

    it("says that a draft deletes a character, and asks about it and its chats before applying", async () => {
        const saved = h.fake.record("characters", "c")!;
        const input = (intent: Pick<RecordLayerValues["latest"], "op" | "text">): DraftInput => ({
            epoch: epoch(),
            scope: "record",
            target: "characters\0c",
            layers: { latest: { ...intent, baseRevision: saved.revision } },
        });
        await put(input({ op: "update", text: JSON.stringify(saved.data) }));
        await render();
        expect(row().textContent).not.toContain(language.recoveryDrafts.deletion);
        await drafts.recoveryDrafts.remove(drafts.recoveryDrafts.entries[0].id);

        await put(input({ op: "delete", text: null }));
        await settle();
        expect(row().textContent).toContain(language.recoveryDrafts.deletion);
        const question = language.recoveryDrafts.applyDeletionConfirm(row().querySelector("h3")!.textContent!);
        for (const wanted of [saved.data.name as string, "chats", "trash"]) expect(question).toContain(wanted);
        io.confirm.mockResolvedValueOnce(false);
        button(language.apply, row()).click();
        await settle();
        expect(io.confirm).toHaveBeenCalledExactlyOnceWith(question);
        expect(h.characterStore.findCharacter("c")).toBeDefined();

        const notified = deferred<void>();
        io.normal.mockImplementationOnce(() => notified.resolve());
        io.confirm.mockResolvedValueOnce(true);
        button(language.apply, row()).click();
        await notified.promise;
        await settle();
        expect(h.fake.record("characters", "c")).toBeNull();
        expect(await journal.listDrafts()).toEqual([]);
    });

    it("keeps a draft whose delete fails: Discard alerts and keeps the row, and an Apply that saved says not to apply it again", async () => {
        const entry = await put(recordInput());
        const removeDraft = vi.spyOn(journal, "removeDraft").mockResolvedValue(false);
        await render();
        button(language.recoveryDrafts.discard, row()).click();
        await settle();
        expect(io.error).toHaveBeenCalledWith(
            `${language.recoveryDrafts.failed}\nError: ${language.recoveryDrafts.removeFailed}`,
        );
        expect(drafts.recoveryDrafts.entries.map((draft) => draft.id)).toEqual([entry.id]);
        expect(row()).not.toBeNull();

        await expect(recovery.applyRecoveryDraft(entry)).rejects.toThrow(language.recoveryDrafts.appliedNotRemoved);
        expect(h.fake.record("ui", "main")!.data.theme).toBe("recovered");
        expect(drafts.recoveryDrafts.entries.map((draft) => draft.id)).toEqual([entry.id]);
        // Applying it again would repeat the saved changes: Apply is off for it while the page lives.
        await settle();
        expect(recovery.recoveryDraftDetails(entry)).toMatchObject({
            canApply: false,
            reason: language.recoveryDrafts.appliedNotRemoved,
        });
        expect([...row().querySelectorAll("button")].some((node) => node.textContent === language.apply)).toBe(false);
        const batches = h.fake.batchCount();
        await expect(recovery.applyRecoveryDraft(entry)).rejects.toThrow(language.recoveryDrafts.appliedNotRemoved);
        expect(h.fake.batchCount()).toBe(batches);
        removeDraft.mockRestore();
        expect((await journal.listDrafts()).map((draft) => draft.id)).toEqual([entry.id]);
    });

    it("opens the recovery dialog from Review and the Advanced settings row only while drafts exist", async () => {
        const { advancedSettingsItems, advancedSettingsSections } = await import("src/ts/setting/advancedSettingsData");
        const item = advancedSettingsItems.find((item) => item.id === "adv.recoveredChanges")!;
        expect(item).toMatchObject({ type: "button", labelKey: "recoveredChanges" });
        expect(
            advancedSettingsSections.some((section) =>
                section.items.some((item) => item.id === "adv.recoveredChanges"),
            ),
        ).toBe(true);
        const { settingContext } = await import("src/ts/setting/utils");
        const { getModelInfoForMode } = await import("src/ts/model/modellist");
        const ctx = settingContext({ modelInfo: getModelInfoForMode("model") });
        expect(item.condition!(ctx)).toBe(false);
        await render(true);
        expect(target.querySelector('[role="status"]')).toBeNull();
        const entry = await put(recordInput());
        await settle();
        expect(item.condition!(ctx)).toBe(true);
        button(language.recoveryDrafts.review).click();
        await settle();
        expect(drafts.recoveryDrafts.isOpen).toBe(true);
        expect(target.querySelector('[role="dialog"]')).not.toBeNull();
        button(language.recoveryDrafts.close).click();
        await settle();
        expect(drafts.recoveryDrafts.isOpen).toBe(false);
        expect(target.querySelector('[role="dialog"]')).toBeNull();
        await item.options!.onClick!();
        await settle();
        expect(target.querySelector('[role="dialog"]')).not.toBeNull();
        await drafts.recoveryDrafts.remove(entry.id);
        await settle();
        expect(item.condition!(ctx)).toBe(false);
        expect(target.querySelector('[role="status"]')).toBeNull();
    });

    it.each(["draft", "translate"] as const)("previews a message saved with only %s text", async (box) => {
        const typed = { input: "Typed first", translate: "", files: [], writerId: "composer", writerVersion: 1 };
        const saved = { input: "", translate: "", files: ["saved-file"], [box]: "The only text" };
        expect(await journal.putComposer("c\0k", saved)).toBe("written");
        const unseen = { moved: () => {} };
        expect(await journal.putComposer("c\0k", typed, undefined, { unseen })).toBe("written");
        await drafts.recoveryDrafts.refresh();
        await render();
        expect(target.querySelector("li p")?.textContent?.trim()).toBe("The only text");
    });

    it.each([
        ["from Settings", "needsEmptyBox"],
        ["while another chat is open", "needsEmptyBox"],
        ["while its box holds text", "needsEmptyBox"],
        ["while another window has text in its box", "unavailable"],
        ["when its chat is deleted at that moment", "unavailable"],
    ] as const)("keeps a message that cannot be applied %s, and says why", async (state, reason) => {
        const value = { input: "First line\nSecond\nThird\nFourth", translate: "", files: [] };
        await journal.fileComposer("c\0k", value, Date.now());
        const { createComposer } = await import("src/ts/process/composerDrafts.svelte");
        const composer = createComposer({ journal });
        if (state !== "from Settings") composer.switchTo(state === "while another chat is open" ? "c\0j" : "c\0k");
        if (state === "while its box holds text") composer.translate = "Unsent";
        if (state === "while another window has text in its box")
            await journal.putComposer("c\0k", { input: "Typed there", translate: "", files: [] });
        if (state === "when its chat is deleted at that moment") {
            const restore = journal.restoreComposerDraft;
            vi.spyOn(journal, "restoreComposerDraft").mockImplementation((...args) => {
                h.chat.acceptRemoteChat({ characterId: "c", id: "k", revision: null, data: null });
                return restore(...args);
            });
        }
        await drafts.recoveryDrafts.refresh();
        await render();
        button(language.apply, row()).click();
        await advanceUntil(() => io.error.mock.calls.length > 0);
        const { failed, [reason]: why } = language.recoveryDrafts;
        expect(io.error).toHaveBeenCalledExactlyOnceWith(`${failed}\nError: ${why}`);
        expect(await journal.listDrafts()).toMatchObject([{ value }]);
        composer.destroy();
    });

    it("copies the whole text of a kept message", async () => {
        const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
        const original = "First line\nSecond\nThird\nFourth";
        const notes = "{{file::notes.txt::Buy milk}}";
        const typed = original + notes;
        const file = (value: object, age: number) =>
            journal.fileComposer("c\0k", { input: "", translate: "", files: [], ...value }, Date.now() - age);
        await file({ input: typed }, 5);
        await file({ input: "Its original", draft: typed, state: "sending", sent: "draft", userMessageId: "m" }, 4);
        // Typed on after the last translation, which stands in the main box with the attached text file.
        await file({ input: `First${notes}`, translate: original, pair: { fileTagsLength: notes.length } }, 3);
        await file({ input: typed, translate: "Its original", pair: { fileTagsLength: 0, language: "ko" } }, 2);
        await file({ files: ["picture"] }, 1);
        await drafts.recoveryDrafts.refresh();
        await render();
        const [picture, ...texts] = [...target.querySelectorAll("li")].reverse();
        expect(picture.querySelector("p")!.textContent).toContain("picture");
        expect(picture.textContent).not.toContain(language.copy);
        for (const row of texts) {
            expect(row.querySelector("p")!.textContent!.trim()).toBe(typed);
            button(language.copy, row).click();
            await settle();
            button(language.copied, row);
        }
        expect(writeText.mock.calls).toEqual(Array(4).fill([typed]));
    });

    it("offers text from an editor whose page is gone to copy or discard, never to apply", async () => {
        const { createDraftJournal } = await import("src/ts/storage/draftJournal");
        const gone = createDraftJournal({ storage: () => localStorage });
        expect(await gone.start()).toBe(true);
        const text = "line 1\nline 2\nline 3\nline 4";
        expect(await gone.putEditorText("draft", "Character Description", text)).toBe("written");
        await gone.close();
        const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
        await drafts.recoveryDrafts.refresh();
        await render();

        expect(row().querySelector("h3")!.textContent).toBe("Character Description");
        expect(row().textContent).toContain(language.recoveryDrafts.fromEditor);
        expect([...row().querySelectorAll("button")].map((node) => node.textContent!.trim())).toEqual([
            language.copy,
            language.export,
            language.recoveryDrafts.discard,
        ]);
        button(language.copy, row()).click();
        await settle();
        expect(writeText).toHaveBeenCalledExactlyOnceWith(text);
        button(language.copied, row());

        button(language.recoveryDrafts.discard, row()).click();
        await settle();
        expect(target.querySelector("li")).toBeNull();
        expect(await journal.listDrafts()).toEqual([]);
    });

    it("retires only the displaced send confirmed as a user message on the server", async () => {
        const send = { translate: "", files: [], state: "sending" as const };
        const displaced = [
            { chatId: "k", id: "confirmed", input: "Confirmed input" },
            { chatId: "k", id: "reply", input: "Input that matches a reply ID" },
            { chatId: "j", id: "another-chat", input: "Input from another chat" },
        ];
        for (const { chatId, id, input } of displaced) {
            const key = `c\0${chatId}`;
            expect(await journal.putComposerSend(key, { ...send, input, userMessageId: id })).toBe("written");
            expect(
                await journal.putComposerSend(key, { ...send, input: "Later send", userMessageId: "replacement" }),
            ).toBe("written");
            await journal.settleComposerSend(key, "replacement");
        }
        await drafts.recoveryDrafts.refresh();
        await render();
        const previews = () =>
            [...target.querySelectorAll("li")].map((li) => li.querySelector("p")?.textContent?.trim()).sort();
        expect(previews()).toEqual(displaced.map(({ input }) => input).sort());

        const chat = plain(h.chat.findChat(refK));
        chat.message.push(
            m("reply", "Assistant reply", "char"),
            m("another-chat", "Same ID"),
            m("confirmed", "Confirmed input"),
        );
        h.chat.acceptRemoteChat({ characterId: "c", id: "k", revision: `${epoch()}:1:99`, data: chat });
        await settle();
        expect(previews()).toEqual(displaced.map(({ input }) => input).sort());

        h.fake.chatBatch([
            {
                characterId: "c",
                chatId: "k",
                baseRevision: h.fake.chat("c", "k")!.revision,
                ops: [{ op: "append", anchor: { after: "c" }, messages: [m("confirmed", "Confirmed input")] }],
            },
        ]);
        await vi.advanceTimersByTimeAsync(60_000);
        await settle();
        expect(previews()).toEqual(["Input from another chat", "Input that matches a reply ID"]);
        const durable = await journal.listDrafts();
        expect(
            durable.map((entry) => (entry.scope === "composer" ? entry.value.userMessageId : entry.id)).sort(),
        ).toEqual(["another-chat", "reply"]);
    });

    it.each(["refused", "failed", "absent"] as const)(
        "keeps a displaced send and its attachment references when the server row read is %s",
        async (outcome) => {
            const key = "c\0k";
            const sent = { input: "Draft input", translate: "", files: ["draft-inlay"], state: "sending" as const };
            expect(await journal.putComposerSend(key, { ...sent, userMessageId: "unconfirmed" })).toBe("written");
            expect(await journal.putComposerSend(key, { ...sent, userMessageId: "replacement", files: [] })).toBe(
                "written",
            );
            await journal.settleComposerSend(key, "replacement");
            await drafts.recoveryDrafts.refresh();
            const [draft] = await journal.listDrafts();

            const reply = deferred<void>();
            const readRows = vi.fn(async () => {
                await reply.promise;
                if (outcome === "failed") throw new TypeError("Offline");
                if (outcome === "refused") return new Response(null, { status: 403 });
                return Response.json({ epoch: epoch(), items: [], chats: [], chatRows: [] });
            });
            const fetch = h.fake.fetch;
            vi.spyOn(h.fake, "fetch").mockImplementation((path, init) =>
                path === "/api/resources/read" && JSON.parse(String(init?.body)).chatRows
                    ? readRows()
                    : fetch(path, init),
            );
            const mirror = plain(h.chat.findChat(refK)!);
            mirror.message.push(m("unconfirmed", sent.input));
            h.chat.acceptRemoteChat({ characterId: "c", id: "k", revision: `${epoch()}:1:99`, data: mirror });
            await settle();

            expect(drafts.recoveryDrafts.entries).toMatchObject([{ id: draft.id }]);
            expect(await journal.listComposerValues()).toMatchObject([{ files: ["draft-inlay"] }]);
            expect(readRows).toHaveBeenCalledOnce();
            reply.resolve();
            await settle();
            expect(await journal.listDrafts()).toMatchObject([{ id: draft.id }]);
            expect(await journal.listComposerValues()).toMatchObject([{ files: ["draft-inlay"] }]);
        },
    );

    it("shows the record name, creation time and remaining lifetime, then removes expired drafts", async () => {
        const createdAt = Date.now() - (47 * 60 + 58) * 60_000;
        const input = recordInput();
        const entry = await put({ ...input, createdAt });
        await render();
        expect(row().querySelector("h3")!.textContent).toBe(language.refusedData.recordKinds.ui);
        expect(row().querySelector("time")!.getAttribute("datetime")).toBe(new Date(createdAt).toISOString());
        expect(row().querySelector("time")!.textContent).toBe(new Date(createdAt).toLocaleString());
        expect(row().textContent).toContain(language.recoveryDrafts.expiresIn(0, 2));
        const parse = vi.spyOn(JSON, "parse");
        await vi.advanceTimersByTimeAsync(60_000);
        svelte.flushSync();
        expect(row().textContent).toContain(language.recoveryDrafts.expiresIn(0, 1));
        expect(parse.mock.calls.filter(([text]) => text === input.layers.latest?.text)).toHaveLength(0);
        expect(drafts.recoveryDrafts.entries[0]).toBe(entry);
        parse.mockRestore();
        await vi.advanceTimersByTimeAsync(60_000);
        svelte.flushSync();
        expect(drafts.recoveryDrafts.entries).toEqual([]);
        expect(target.querySelector("li")).toBeNull();
        expect(await journal.listDrafts()).toEqual([]);
        await drafts.recoveryDrafts.refresh();
        expect(drafts.recoveryDrafts.entries.some((draft) => draft.id === entry.id)).toBe(false);
    });

    it("shows and exports the time of a change that was filed later, with the lifetime since its filing", async () => {
        const changedAt = Date.now() - 3 * 86_400_000;
        await put({ ...recordInput(), changedAt });
        await render();
        expect(row().querySelector("time")!.getAttribute("datetime")).toBe(new Date(changedAt).toISOString());
        expect(row().querySelector("time")!.textContent).toBe(new Date(changedAt).toLocaleString());
        expect(row().textContent).toContain(language.recoveryDrafts.expiresIn(48, 0));
        button(language.export, row()).click();
        await settle();
        const date = new Date(changedAt).toISOString().replaceAll(":", "-");
        expect(io.download.mock.calls[0][0]).toBe(`recovered-change-${date}.json`);
    });

    it("expires an outstanding Apply after another tab discards the last draft", async () => {
        const { createDraftJournal, JOURNAL_ENTRY_TTL_MS } = await import("src/ts/storage/draftJournal");
        const entry = await put({ ...recordInput(), createdAt: Date.now() - JOURNAL_ENTRY_TTL_MS + 120_000 });
        h.fake.holdNextBatchResponse = true;
        const { ResourceFlushTimeoutError } = await import("src/ts/storage/resourceFlushWait");
        await expect(settleFlush(recovery.applyRecoveryDraft(entry))).rejects.toBeInstanceOf(ResourceFlushTimeoutError);
        expect(h.fake.releaseBatchResponse).not.toBeNull();
        h.fake.releaseBatchResponse!();
        await h.sync.flushResources();
        expect(drafts.recoveryApplyAttempts.has(entry.id)).toBe(true);

        const otherTab = createDraftJournal({ storage: () => localStorage });
        try {
            expect(await otherTab.start()).toBe(true);
            expect(otherTab.tabId).not.toBe(journal.tabId);
            expect(await otherTab.removeDraft(entry.id)).toBe(true);
            await drafts.recoveryDrafts.open();
            expect(drafts.recoveryDrafts.entries).toEqual([]);
            expect(drafts.recoveryApplyAttempts.has(entry.id)).toBe(true);

            vi.setSystemTime(entry.createdAt + JOURNAL_ENTRY_TTL_MS);
            await vi.advanceTimersByTimeAsync(60_000);
            expect(drafts.recoveryApplyAttempts.has(entry.id)).toBe(false);
        } finally {
            await otherTab.close();
        }
    });
});
