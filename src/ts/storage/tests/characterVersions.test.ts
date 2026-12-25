import { flushSync, tick } from "svelte";
import { Hono } from "hono";
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { CARD_SNAPSHOT_FIELDS, HEAD_LOCAL_CHARACTER_FIELDS } from "../../../../shared/characterVersions.ts";
import { language } from "src/lang";
import { bootMutations, plain, refK, refJ, mutationSync, warmMutationGraph } from "./mutationStoresHarness";
import { deferred } from "./fakeResourceServer";
import { settleFlush } from "./flushRetry";
import { createProbe } from "./reactiveProbe.svelte";

const { transport, alerts } = vi.hoisted(() => ({
    transport: { fetch: null as null | ((path: string, init?: RequestInit) => Promise<Response>) },
    alerts: { error: vi.fn(), normal: vi.fn() },
}));
vi.mock("../serverAuth", async () =>
    (await import("./serverAuthMock")).createServerAuthMock({
        authFetch: (path, init, options) => {
            options?.beforeDispatch?.();
            return transport.fetch!(path, init);
        },
    }),
);
vi.mock("../../alert", async () =>
    (await import("../../tests/alertMock")).createAlertMock({ alertError: alerts.error, alertNormal: alerts.normal }),
);
vi.mock("../../parser/parser.svelte", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../../parser/parser.svelte")>()),
    risuChatParser: (text: string) => text,
    hasher: vi.fn(),
}));
vi.mock("../../globalApi.svelte", async () => (await import("../../tests/globalApiMock")).createGlobalApiMock());

const meta = (id: string) => ({ id, label: id, characterVersion: id, createdAt: 123 });
const lore = {
    id: "old-lore",
    key: "town",
    comment: "Old town",
    content: "Old streets",
    mode: "normal",
    insertorder: 100,
    alwaysActive: false,
    secondkey: "",
    selective: false,
};
const snapshot = (id = "v1", name = "Archive") => ({
    id,
    characterId: "c",
    label: id,
    createdAt: 123,
    card: {
        name,
        firstMessage: "Archived greeting",
        desc: "Archived description",
        globalLore: [lore],
        defaultVariables: "mood=calm",
        additionalAssets: [["portrait", "old.png", "png"]],
    },
});

/** Lists versions of `c` as a version change does on the server, and lets the tab take the record over. */
async function listVersions({ fake, sync }: Awaited<ReturnType<typeof bootMutations>>, ids: string[]) {
    const { data, revision } = fake.record("characters", "c")!;
    const listed = fake.store.put(fake.kind("characters"), "c", { ...data, versions: ids.map(meta) }, revision, {
        versionChange: true,
    });
    sync.noteRemoteChanges({
        resources: [{ kind: "characters", id: "c", revision: listed.revision }],
        chats: [],
        chatOrders: [],
    });
    await vi.advanceTimersByTimeAsync(1000);
    expect(sync.heldRecordRevision("characters", "c")).toBe(listed.revision);
}

async function boot() {
    vi.resetModules();
    const b = await bootMutations((fake) => {
        transport.fetch = fake.fetch;
    });
    const versions = await import("../characterVersions.svelte");
    onTestFinished(() => {
        versions.resetCharacterVersions();
        b.fake.close();
    });
    b.fake.set("characterVersions", "v1", snapshot());
    b.fake.set("characterVersions", "v2", snapshot("v2", "Second archive"));
    b.characterStore.updateCharacter("c", {
        name: "Head",
        firstMessage: "Head greeting",
        desc: "Head description",
        globalLore: [],
        translatorNote: "Only on head",
        defaultVariables: "mood=angry",
        ttsMode: "webspeech",
        ttsSpeech: "head-voice",
        vits: { id: "head-model", name: "Head model" },
        structuredMemoryLanguage: "ko",
        structuredMemoryInstructions: "Head memory",
        customNotificationMessage: "Head notice",
        remoteMedia: { allowed: ["pics.example"], refused: [] },
        notes: "Private notes",
        chatFolders: [{ id: "folder", name: "Private", color: "", folded: false }],
    });
    await b.sync.flushResources();
    await listVersions(b, ["v1", "v2"]);
    b.fake.requests.length = 0;
    b.sync.setRemoteResourceOwner("characterVersions", {
        apply: versions.noteRemoteCharacterVersion,
        reconcile: versions.reconcileCharacterVersions,
    });
    const pin = (id: string | undefined) =>
        id === undefined
            ? b.chat.setChatMeta(refK, {}, ["characterVersionId"])
            : b.chat.setChatMeta(refK, { characterVersionId: id });
    const remote = (id: string, revision: string | null) =>
        b.sync.noteRemoteChanges({
            resources: [{ kind: "characterVersions", id, revision }],
            chats: [],
            chatOrders: [],
        });
    const reads = () =>
        b.fake.requests
            .flatMap((request) => request.body?.refs ?? [])
            .filter((ref: { kind: string }) => ref.kind === "characterVersions");
    return { ...b, versions, pin, remote, reads };
}

type Booted = Awaited<ReturnType<typeof boot>>;

/** Captures the answer before a change and delivers it on release, even after an abort. */
function holdNextRead(b: Booted) {
    const arrived = deferred<AbortSignal | null | undefined>();
    const release = deferred();
    transport.fetch = async (path, init) => {
        if (path !== "/api/resources/read") return b.fake.fetch(path, init);
        transport.fetch = b.fake.fetch;
        const response = await b.fake.fetch(path, init);
        arrived.resolve(init?.signal);
        await release.promise;
        return response;
    };
    return { arrived: arrived.promise, release: release.resolve };
}

beforeAll(() => warmMutationGraph(() => import("../characterVersions.svelte")), 60_000);
beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
    mutationSync.stopAll();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.clearAllMocks();
});

describe("the chat's effective character", () => {
    it("loads only requested snapshots and reactively follows pin changes, while unpinned chats and groups keep the head", async () => {
        const b = await boot();
        b.selectionModule.selectCharacter("c");
        b.chat.selectChat("c", "k");
        const probe = createProbe(() => b.versions.effectiveCharacter()?.name);
        onTestFinished(probe.dispose);
        expect(probe.derived()).toBe("Head");
        await tick();
        expect(b.reads()).toEqual([]);
        b.pin("v1");
        flushSync();
        const first = b.versions.resolveEffectiveCharacter(refK);
        const second = b.versions.resolveEffectiveCharacter(refK);
        await Promise.all([first, second]);
        flushSync();
        expect(probe.seen.at(-1)).toBe("Archive");
        expect(probe.derived()).toBe("Archive");
        expect(b.reads()).toEqual([{ kind: "characterVersions", id: "v1" }]);
        b.pin("v2");
        flushSync();
        await b.versions.resolveEffectiveCharacter(refK);
        flushSync();
        expect(probe.seen.at(-1)).toBe("Second archive");
        b.pin("v1");
        flushSync();
        expect(probe.seen.at(-1)).toBe("Archive");
        expect(b.reads()).toHaveLength(2);
        b.pin(undefined);
        flushSync();
        expect(probe.seen.at(-1)).toBe("Head");
        expect(b.versions.effectiveCharacter(refJ)).toBe(b.character("c"));
        const group = b.characterStore.addCharacter({
            chaId: "group",
            type: "group",
            name: "Group",
            characters: ["c"],
            chats: [{ id: "g-chat", name: "G", message: [], note: "", localLore: [], characterVersionId: "v1" }],
        });
        expect(await b.versions.resolveEffectiveCharacter({ chaId: group, chatId: "g-chat" })).toEqual({
            character: b.character(group),
        });
        expect(b.reads()).toHaveLength(2);
    });

    it("replaces the entire card domain, keeps head-local fields live, and refuses snapshot edits", async () => {
        const b = await boot();
        b.pin("v1");
        const before = plain(b.fake.record("characterVersions", "v1")!.data);
        const { character: view } = await b.versions.resolveEffectiveCharacter(refK);
        if (!view || view.type !== "character") throw new Error("Expected the pinned character");
        const card = before.card;
        for (const field of CARD_SNAPSHOT_FIELDS) {
            expect(view![field], field).toEqual(card[field]);
            expect(Object.hasOwn(view!, field), field).toBe(Object.hasOwn(card, field));
            expect(field in view!, field).toBe(Object.hasOwn(card, field));
        }
        for (const field of HEAD_LOCAL_CHARACTER_FIELDS) expect(view![field], field).toEqual(b.character("c")[field]);
        expect(view!.versions).toEqual([meta("v1"), meta("v2")]);
        expect(plain(view)).not.toHaveProperty("translatorNote");
        b.characterStore.updateCharacter("c", {
            ttsSpeech: "new-voice",
            structuredMemoryInstructions: "New instructions",
            customNotificationMessage: "New notice",
            desc: "New head description",
        });
        expect(view).toMatchObject({
            desc: "Archived description",
            ttsSpeech: "new-voice",
            structuredMemoryInstructions: "New instructions",
            customNotificationMessage: "New notice",
        });
        expect(() => {
            view!.name = "Changed";
        }).toThrow(TypeError);
        expect(() => {
            view!.globalLore[0].content = "Changed";
        }).toThrow(TypeError);
        expect(() => {
            // Typed read-only; the frozen list must refuse the push at run time too.
            (view!.additionalAssets as unknown as string[][]).push(["new", "new.png", "png"]);
        }).toThrow(TypeError);
        expect(() => {
            delete view!.desc;
        }).toThrow(TypeError);
        expect(b.fake.record("characterVersions", "v1")!.data).toEqual(before);
        expect(b.character("c").name).toBe("Head");
    });

    it("refreshes observed cards on feed changes and marks feed deletions as missing", async () => {
        const b = await boot();
        b.pin("v1");
        await b.versions.resolveEffectiveCharacter(refK);
        const probe = createProbe(() => b.versions.effectiveCharacter(refK)?.name);
        onTestFinished(probe.dispose);
        b.fake.set("characterVersions", "v1", snapshot("v1", "Revised archive"));
        b.remote("v1", b.fake.record("characterVersions", "v1")!.revision);
        await b.versions.resolveEffectiveCharacter(refK);
        flushSync();
        expect(probe.seen.at(-1)).toBe("Revised archive");
        b.fake.store.delete(b.fake.kind("characterVersions"), "v1", b.fake.record("characterVersions", "v1")!.revision);
        b.remote("v1", null);
        expect(b.versions.effectiveCharacterState(refK).state).toBe("missing");
        expect(await b.versions.resolveEffectiveCharacter(refK)).toEqual({ missingVersionId: "v1" });
    });

    it.each(["change", "delete"] as const)(
        "fences an in-flight snapshot read when the feed reports %s",
        async (event) => {
            const b = await boot();
            b.pin("v1");
            const held = holdNextRead(b);
            const pending = b.versions.resolveEffectiveCharacter(refK);
            await held.arrived;
            if (event === "change") {
                b.fake.set("characterVersions", "v1", snapshot("v1", "Fresh archive"));
                b.remote("v1", b.fake.record("characterVersions", "v1")!.revision);
            } else {
                b.fake.store.delete(
                    b.fake.kind("characterVersions"),
                    "v1",
                    b.fake.record("characterVersions", "v1")!.revision,
                );
                b.remote("v1", null);
            }
            held.release();
            const resolved = await pending;
            if (event === "change") {
                expect(resolved.character?.name).toBe("Fresh archive");
                expect(b.versions.effectiveCharacter(refK)?.name).toBe("Fresh archive");
            } else {
                expect(resolved).toEqual({ missingVersionId: "v1" });
                expect(b.versions.effectiveCharacterState(refK).state).toBe("missing");
            }
        },
    );

    it.each([
        {
            title: "nothing when the owner was deleted",
            change: (b: Booted) => b.characterStore.removeCharacter("c"),
            expected: {},
        },
        {
            title: "the head when the chat was unpinned",
            change: (b: Booted) => b.pin(undefined),
            expected: { name: "Head", versionId: undefined },
        },
        {
            title: "the new pin's card when that snapshot is loaded",
            change: (b: Booted) => b.pin("v1"),
            expected: { name: "Archive", versionId: "v1" },
        },
        {
            title: "a failure, not a gone snapshot, when the new pin's snapshot is not loaded",
            change: (b: Booted) => b.pin("v5"),
            expected: "rejects" as const,
        },
    ])("after three retries for changed pins, answers for a change during the last read: $title", async (row) => {
        const b = await boot();
        const ids = ["v1", "v2", "v3", "v4", "v5"];
        for (const id of ids.slice(2)) b.fake.set("characterVersions", id, snapshot(id, `Archive ${id}`));
        await listVersions(b, ids);
        b.pin("v1");
        let held = holdNextRead(b);
        const pending = b.versions.resolveEffectiveCharacter(refK);
        // Each of the first three reads finds the chat repinned; a resolution that gives up early fails below.
        for (const next of ["v2", "v3", "v4"]) {
            await Promise.race([held.arrived, pending]);
            b.pin(next);
            const release = held.release;
            held = holdNextRead(b);
            release();
        }
        await Promise.race([held.arrived, pending]);
        row.change(b);
        held.release();
        if (row.expected === "rejects") {
            await expect(pending).rejects.toThrow();
        } else {
            const { character, ...answer } = await pending;
            expect({ name: character?.name, ...answer }).toEqual(row.expected);
        }
        expect(b.reads().map((ref: { id: string }) => ref.id)).toEqual(["v1", "v2", "v3", "v4"]);
        if (row.expected === "rejects") {
            // The snapshot exists: the next resolution reads it.
            const { character, versionId } = await b.versions.resolveEffectiveCharacter(refK);
            expect({ name: character?.name, versionId }).toEqual({ name: "Archive v5", versionId: "v5" });
        }
    });

    it("reconciles changed and removed snapshots after reconnect without reading unrelated snapshots", async () => {
        const b = await boot();
        b.pin("v1");
        await b.versions.resolveEffectiveCharacter(refK);
        b.fake.set("characterVersions", "v1", snapshot("v1", "After reconnect"));
        b.sync.reconcileRemote(b.fake.store.listRevisions());
        expect((await b.versions.resolveEffectiveCharacter(refK)).character?.name).toBe("After reconnect");
        b.fake.store.delete(b.fake.kind("characterVersions"), "v1", b.fake.record("characterVersions", "v1")!.revision);
        b.sync.reconcileRemote(b.fake.store.listRevisions());
        expect(await b.versions.resolveEffectiveCharacter(refK)).toEqual({ missingVersionId: "v1" });
        expect(b.reads().every((ref: { id: string }) => ref.id === "v1")).toBe(true);
    });

    it("reports a failed read separately from a deleted snapshot and permits an explicit retry", async () => {
        const b = await boot();
        b.pin("v1");
        const failure = new Error("Snapshot connection lost");
        transport.fetch = async () => {
            throw failure;
        };
        await expect(b.versions.resolveEffectiveCharacter(refK)).rejects.toThrow("Snapshot connection lost");
        expect(b.versions.effectiveCharacterState(refK).state).toBe("failed");
        expect(await b.versions.resolveEffectiveCharacterOrAlert(refK)).toBeNull();
        expect(alerts.error).toHaveBeenLastCalledWith(language.characterVersions.loadFailed);
        expect(alerts.error).not.toHaveBeenCalledWith(language.characterVersions.gone);
        transport.fetch = b.fake.fetch;
        expect((await b.versions.resolveEffectiveCharacter(refK)).character?.name).toBe("Archive");
    });

    it("releases Send and other waiters on a stalled snapshot and ignores its answer after a retry", async () => {
        const b = await boot();
        b.pin("v1");
        const { loadOverrideOwner, overrideOwnerUnloaded } = await import("../../process/loreOverrides");
        const held = holdNextRead(b);
        const sending = loadOverrideOwner(refK);
        const action = b.versions.resolveEffectiveCharacter(refK).catch((error: unknown) => error);
        const signal = await held.arrived;
        await vi.advanceTimersByTimeAsync(30_000);
        expect(b.versions.effectiveCharacterState(refK).state).toBe("failed");
        expect(signal?.aborted).toBe(true);
        expect(b.reads()).toHaveLength(1);
        await sending;
        expect(await action).toBeInstanceOf(Error);
        expect(overrideOwnerUnloaded(refK)).toBe(true);

        b.fake.set("characterVersions", "v1", snapshot("v1", "Fresh archive"));
        await loadOverrideOwner(refK);
        expect(b.reads()).toHaveLength(2);
        expect(b.versions.effectiveCharacter(refK)?.name).toBe("Fresh archive");
        held.release();
        await vi.advanceTimersByTimeAsync(0);
        expect(b.versions.effectiveCharacter(refK)?.name).toBe("Fresh archive");
    });

    it("bounds an unlisted pin's head lookup and only reports deletion after an answer", async () => {
        const b = await boot();
        b.pin("unlisted");
        const held = holdNextRead(b);
        const action = b.versions.resolveEffectiveCharacter(refK).catch((error: unknown) => error);
        const signal = await held.arrived;
        await vi.advanceTimersByTimeAsync(30_000);
        expect(signal?.aborted).toBe(true);
        expect(await action).toBeInstanceOf(Error);
        expect(await b.versions.resolveEffectiveCharacter(refK)).toEqual({ missingVersionId: "unlisted" });
        held.release();
    });

    it("checks orphaned overrides against the pinned lore and refuses a gone snapshot before writes", async () => {
        const b = await boot();
        b.pin("v1");
        b.chat.setChatMeta(refK, { loreOverrides: [{ entry: { ...lore, content: "Chat's town" } }] });
        const { loadOverrideOwner, refuseOrphanedOverrides } = await import("../../process/loreOverrides");
        await loadOverrideOwner(refK);
        expect(refuseOrphanedOverrides(refK)).toBe(false);
        expect(alerts.error).not.toHaveBeenCalled();
        b.pin(undefined);
        expect(refuseOrphanedOverrides(refK)).toBe(true);
        b.pin("v1");
        await b.sync.flushResources();
        b.remote("v1", null);
        const before = b.serverText();
        const batches = b.fake.batchCount();
        expect(refuseOrphanedOverrides(refK)).toBe(true);
        expect(alerts.error).toHaveBeenLastCalledWith(language.characterVersions.gone);
        await b.sync.flushResources();
        expect(b.serverText()).toBe(before);
        expect(b.fake.batchCount()).toBe(batches);
    });

    it("defaults chat variables from the pinned card while retaining chat overrides and other chats' head defaults", async () => {
        const b = await boot();
        b.pin("v1");
        b.selectionModule.selectCharacter("c");
        b.chat.selectChat("c", "k");
        await b.versions.resolveEffectiveCharacter(refK);
        const { getChatVar, getChatVarOf } = await import("../../parser/chatVar.svelte");
        expect(getChatVar("mood")).toBe("calm");
        expect(getChatVarOf(refK, "mood")).toBe("calm");
        expect(getChatVarOf(refJ, "mood")).toBe("angry");
        b.chat.setChatMeta(refK, { scriptstate: { $mood: "curious" } });
        expect(getChatVar("mood")).toBe("curious");
        expect(getChatVarOf(refK, "mood")).toBe("curious");
    });

    it("extracts an independently editable snapshot with a new identity and first chat, without head-local settings", async () => {
        const b = await boot();
        const source = b.serverText();
        const cached = plain(await b.versions.loadCharacterVersion("v1"));
        const id = await b.versions.extractVersionAsCharacter("c", "v1");
        expect(id).toMatch(/^[0-9a-f-]{36}$/);
        expect(id).not.toBe("c");
        const created = b.character(id!);
        expect(created).toMatchObject({
            chaId: id,
            name: "Archive (v1)",
            imported: true,
            desc: "Archived description",
            firstMessage: "Archived greeting",
            globalLore: [lore],
        });
        expect(created.versions).toBeUndefined();
        expect(created.chatFolders).toEqual([]);
        expect(created.notes).toBe("");
        expect(created.ttsSpeech).not.toBe("head-voice");
        expect(created.vits).toBeUndefined();
        expect(created.structuredMemoryLanguage).not.toBe("ko");
        expect(created.structuredMemoryInstructions).not.toBe("Head memory");
        expect(created.customNotificationMessage).not.toBe("Head notice");
        // A new character asks again before it loads anything from another server.
        expect(created.remoteMedia).toBeUndefined();
        expect(created.trashTime).toBeFalsy();
        expect(created.chats).toHaveLength(1);
        expect(created.chats[0]).toMatchObject({ name: "Chat 1", message: [] });
        expect(created.chats[0].characterVersionId).toBeUndefined();
        expect(b.selection.characterId).toBe(id);
        expect(b.fake.record("characters", id!)!.data.name).toBe("Archive (v1)");
        created.globalLore[0].content = "Editable clone";
        await b.sync.flushResources();
        expect(b.fake.record("characters", id!)!.data.globalLore[0].content).toBe("Editable clone");
        expect(plain(await b.versions.loadCharacterVersion("v1"))).toEqual(cached);
        const originalRecords = JSON.parse(source);
        expect(b.fake.record("characters", "c")!.data).toEqual(
            originalRecords.kinds.characters.find((entry: { id: string }) => entry.id === "c").data,
        );
        expect(b.fake.record("characterVersions", "v1")!.data).toEqual(cached);
    });

    it("keeps one selected clone when its save times out and the batch completes later", async () => {
        const b = await boot();
        b.selectionModule.selectCharacter("c");
        b.fake.holdNextBatch = true;
        try {
            const id = await settleFlush(b.versions.extractVersionAsCharacter("c", "v1"));
            expect(id).toBeTruthy();
            expect(b.selection.characterId).toBe(id);
            expect(b.character(id!).chats).toHaveLength(1);
            expect(b.fake.releaseBatch).not.toBeNull();
            expect(alerts.error).toHaveBeenCalledExactlyOnceWith(language.characterVersions.cloneUnconfirmed);
        } finally {
            b.fake.releaseBatch?.();
            await b.sync.flushResources();
        }
        const [clone] = b.characterList().filter((entry) => entry.chaId !== "c");
        expect(b.characterList()).toHaveLength(2);
        expect(b.record("characters", clone.chaId).name).toBe("Archive (v1)");
        expect(b.fake.chat(clone.chaId, clone.chats[0].id)).not.toBeNull();
    });

    it("reports a blocked save without losing the clone or overriding a newer character selection", async () => {
        const b = await boot();
        b.selectionModule.selectCharacter("c");
        vi.spyOn(b.sync, "flushResources").mockImplementationOnce(async () => {
            b.selectionModule.selectCharacter(null);
            throw new b.sync.GenerationBlockedError();
        });
        const id = await b.versions.extractVersionAsCharacter("c", "v1");
        expect(b.selection.characterId).toBeNull();
        expect(b.character(id!).name).toBe("Archive (v1)");
        expect(alerts.error).toHaveBeenCalledExactlyOnceWith(language.characterVersions.cloneUnconfirmed);
    });

    it("warns when a clone's initial chat was refused", async () => {
        const b = await boot();
        vi.spyOn(b.sync, "flushResources").mockImplementationOnce(async () => {
            const { chaId, chats } = b.characterList().at(-1)!;
            return { discarded: [], refused: [`chats/${chaId}/${chats[0].id}`] };
        });
        const id = await b.versions.extractVersionAsCharacter("c", "v1");
        expect(b.selection.characterId).toBe(id);
        expect(alerts.error).toHaveBeenCalledExactlyOnceWith(language.characterVersions.cloneUnconfirmed);
    });

    it("reads pins from unloaded summaries and persists pin changes through chat metadata", async () => {
        const b = await boot();
        b.pin("v1");
        await b.sync.flushResources();
        const summaries = b.fake.store.readKinds([], { chatSummaries: true });
        b.chat.seedChats(summaries.chatSummaries!, summaries.chatOrders!);
        b.chat.assembleChats(b.characterList(), summaries.chatSummaries!, summaries.chatOrders!);
        expect(b.chat.findChat(refK)).toBeUndefined();
        expect(b.chat.chatCharacterVersionId(refK)).toBe("v1");
        expect((await b.versions.resolveEffectiveCharacter(refK)).character?.name).toBe("Archive");
        b.pin("v2");
        await b.sync.flushResources();
        const updated = b.fake.store
            .readKinds([], { chatSummaries: true })
            .chatSummaries!.find((entry) => entry.id === "k");
        expect(updated).toMatchObject({ characterVersionId: "v2" });
        expect(b.chat.chatCharacterVersionId(refK)).toBe("v2");
    });

    it("serves the pinned card to tab MCP tools and refuses card patches for that request chat", async () => {
        const b = await boot();
        b.pin("v1");
        await b.versions.resolveEffectiveCharacter(refK);
        await b.sync.flushResources();
        const { tabRisuAccessHostFor } = await import("../../process/mcp/risuaccess/host");
        const host = tabRisuAccessHostFor(refK);
        expect(host.getCharacter("c")?.name).toBe("Archive");
        const before = b.serverText();
        expect(host.updateCharacter("c", { desc: "Tool edit" })).toMatchObject({
            ok: false,
            error: expect.stringContaining("saved version"),
        });
        await b.sync.flushResources();
        expect(b.serverText()).toBe(before);
        expect(tabRisuAccessHostFor(refJ).updateCharacter("c", { desc: "Head edit" })).toEqual({ ok: true });
        expect(b.character("c").desc).toBe("Head edit");
    });
});

// The route is real; only authentication and maintenance are outside this test's scope.
const ROUTE = "../../../../server/src/routes/characterVersions.ts";
async function lifecycle() {
    const b = await boot();
    const { registerCharacterVersionRoutes } = await import(/* @vite-ignore */ ROUTE);
    const app = new Hono();
    const held = new Set<string>();
    registerCharacterVersionRoutes(app, {
        store: b.fake.store,
        auth: { checkAuth: async () => undefined },
        limiter: async (_c: unknown, next: () => Promise<void>) => next(),
        maintenance: { assertOpen() {} },
        characterHeld: (id: string) => held.has(id),
    });
    const answers: { status: number; body: unknown }[] = [];
    transport.fetch = async (path, init) => {
        if (!path.startsWith("/api/character-versions/")) return b.fake.fetch(path, init);
        const answer = await app.request(path, init);
        answers.push({ status: answer.status, body: await answer.clone().json() });
        return answer;
    };
    const source = b.characterStore.addCharacter({ name: "Incoming", desc: "Incoming card" });
    await b.sync.flushResources();
    const call = (action: "merge" | "activate" | "delete") =>
        action === "merge"
            ? b.versions.mergeCharacterVersions({
                  targetChaId: "c",
                  sourceChaId: source,
                  snapshotLabel: "Old head",
                  existingChatsMode: "followLatest",
              })
            : action === "activate"
              ? b.versions.activateCharacterVersion({ characterId: "c", versionId: "v1", snapshotLabel: "Old head" })
              : b.versions.deleteCharacterVersion({ characterId: "c", versionId: "v1" });
    return { ...b, held, answers, source, call };
}

describe("version lifecycle round trips", () => {
    it("rejects an older server's override warning without a confirmation token", async () => {
        const b = await lifecycle();
        transport.fetch = async (path, init) => {
            if (path !== "/api/character-versions/activate") return b.fake.fetch(path, init);
            return Response.json(
                {
                    error: "chatLoreOverrideOrphaned",
                    chats: [{ chatId: "k", name: "Town", entries: [{ id: "x", name: "Streets" }] }],
                },
                { status: 409 },
            );
        };
        await expect(b.call("activate")).rejects.toThrow("Unreadable character version response");
    });

    it("rereads both characters when a committed merge loses its reply", async () => {
        const b = await lifecycle();
        const dispatch = transport.fetch!;
        transport.fetch = async (path, init) => {
            const response = await dispatch(path, init);
            if (path !== "/api/character-versions/merge") return response;
            // Another tab edits the source before this tab can resolve the uncertain outcome.
            b.fake.set("characters", b.source, { ...b.record("characters", b.source), name: "Renamed elsewhere" });
            throw new TypeError("Lost merge reply");
        };

        await expect(b.call("merge")).rejects.toMatchObject({ status: 0, notSent: false });
        expect(b.answers).toMatchObject([{ status: 200 }]);
        const target = b.fake.record("characters", "c")!;
        expect(target.data.name).toBe("Incoming");
        expect(target.data.versions).toEqual([meta("v1"), meta("v2"), expect.objectContaining({ label: "Old head" })]);
        expect(b.record("characterVersions", target.data.versions[2].id)).toMatchObject({
            characterId: "c",
            card: { name: "Head" },
        });
        expect(b.character("c").name).toBe("Incoming");
        expect(b.character("c").versions).toEqual(target.data.versions);
        expect(b.sync.heldRecordRevision("characters", "c")).toBe(target.revision);
        expect(b.character(b.source).name).toBe("Renamed elsewhere");
    });

    it.each(["merge", "activate", "delete"] as const)(
        "returns the %s route's 200 with the updated head already installed",
        async (action) => {
            const b = await lifecycle();
            const answer = await b.call(action);
            expect(b.answers).toEqual([{ status: 200, body: answer }]);
            expect(answer).not.toHaveProperty("error");
            expect(b.character("c").name).toBe(
                action === "merge" ? "Incoming" : action === "activate" ? "Archive" : "Head",
            );
            const ids = b.character("c").versions.map((entry: { id: string }) => entry.id);
            if (action === "delete") {
                expect(ids).toEqual(["v2"]);
                expect(await b.versions.loadCharacterVersion("v1")).toBeNull();
            } else {
                expect(ids).toHaveLength(3);
                expect(ids).toContain((answer as { version: { id: string } }).version.id);
            }
            expect(b.character("c").ttsSpeech).toBe("head-voice");
        },
    );

    it.each(["merge", "activate", "delete"] as const)(
        "returns the %s route's 409 refusal object without changing the head",
        async (action) => {
            const b = await lifecycle();
            let expected: unknown;
            if (action === "merge") {
                b.held.add("c");
                expected = { error: "generating" };
            } else if (action === "activate") {
                b.fake.store.delete(
                    b.fake.kind("characterVersions"),
                    "v1",
                    b.fake.record("characterVersions", "v1")!.revision,
                );
                expected = { error: "characterVersionGone", versionId: "v1" };
            } else {
                b.pin("v1");
                await b.sync.flushResources();
                expected = { error: "versionInUse", chatCount: 1 };
            }
            const answer = await b.call(action);
            expect(b.answers).toEqual([{ status: 409, body: expected }]);
            expect(answer).toEqual(expected);
            expect(b.character("c").name).toBe("Head");
            expect(b.character("c").versions).toEqual([meta("v1"), meta("v2")]);
        },
    );
});

it("drops cached snapshots when the database epoch changes", async () => {
    const b = await boot();
    b.pin("v1");
    expect((await b.versions.resolveEffectiveCharacter(refK)).character?.name).toBe("Archive");
    mutationSync.stopAll();
    const { StoreBackedServer } = await import("./storeBackedServer");
    const restored = await StoreBackedServer.create();
    onTestFinished(() => restored.close());
    restored.set("characters", "c", b.fake.record("characters", "c")!.data);
    restored.set("characterVersions", "v1", snapshot("v1", "Restored archive"));
    transport.fetch = restored.fetch;
    const client = await import("../resourceClient");
    client.setResourceEpoch(restored.store.epoch());
    expect((await b.versions.resolveEffectiveCharacter(refK)).character?.name).toBe("Restored archive");
});
