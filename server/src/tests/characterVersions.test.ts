// @vitest-environment node
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Chat, ChatLoreOverride } from "../../../shared/database.ts";
import type { CharacterVersionMergeAnswer } from "../../../shared/characterVersions.ts";
import type { ChatOp } from "../../../shared/chats.ts";
import type { GenerationProgressEntry } from "../../../shared/events.ts";
import type { ChatReadRecord, ResourceReadRefsResult, ResourceRevisionListing } from "../../../shared/resources.ts";
import * as feeds from "../data/changeFeed.ts";
import { createKindRegistry, DEFAULT_RESOURCE_KINDS } from "../data/kinds.ts";
import { createResourceStore } from "../data/resourceStore.ts";
import * as locks from "../jobs/generationLock.ts";
import { createResourceTestClient, type ResourceTestClient } from "./testSupport.ts";

const NOW = 2_000_000_000_000;
const clients: ResourceTestClient[] = [];
const createFeed = feeds.createChangeFeed;
const createLock = locks.createGenerationLock;
beforeEach(() => vi.useFakeTimers({ toFake: ["Date"], now: NOW }));
afterEach(async () => {
    vi.restoreAllMocks();
    for (const client of clients.splice(0)) await client.close();
    vi.useRealTimers();
});

async function body<T = Record<string, unknown>>(response: Response, status = 200): Promise<T> {
    const data = await response.json();
    expect(response.status, JSON.stringify(data)).toBe(status);
    return data as T;
}

const lore = (id: string) => ({
    id,
    key: id,
    comment: id,
    content: `Lore ${id}`,
    insertorder: 100,
    alwaysActive: true,
    secondkey: "",
    selective: false,
    mode: "normal" as const,
});
const overrides: ChatLoreOverride[] = [
    { entry: lore("shared"), off: true },
    { entry: lore("old-only"), off: false },
];
const oldEntry = { id: "old", label: "Earlier", characterVersion: "0", createdAt: 1 };
const targetCard = {
    name: "A",
    characterVersion: "1",
    desc: "A description",
    nickname: "Only A has this",
    firstMessage: "Opening",
    alternateGreetings: ["Side", "Removed", "Repeated"],
    globalLore: [lore("shared"), lore("old-only")],
    customscript: [{ in: "A", out: "a", type: "editoutput", flag: "g" }],
    backgroundCSS: ".a {}",
    backgroundHTML: "<p>A only</p>",
    modules: ["module-a"],
    tags: ["a"],
};
const sourceCard = {
    name: "B",
    characterVersion: "2",
    desc: "B description",
    firstMessage: "Side",
    alternateGreetings: ["Repeated", "Opening", "Repeated"],
    globalLore: [lore("shared")],
    customscript: [{ in: "B", out: "b", type: "editoutput", flag: "g" }],
    backgroundCSS: ".b {}",
    modules: ["module-b"],
    tags: ["b"],
};
const local = {
    ttsMode: "openai",
    ttsSpeech: "A voice",
    ttsReadOnlyQuoted: true,
    oaiVoice: "alloy",
    hfTTS: { model: "a-model", language: "ko" },
    vits: { id: "a-vits" },
    supaMemory: true,
    supaMemoryOnCount: 3,
    structuredMemoryLanguage: "ko",
    structuredMemoryInstructions: "Remember A's story",
    customNotificationMessage: "A is ready",
    remoteMedia: { allowed: ["a.example"], refused: [] },
    chatFolders: [{ id: "folder-a", name: "A folder" }],
    imported: true,
    notes: "A private note",
};

// The fixture's head-local keys, including the normalizer's voicevox default. Expectations do not
// use the production card extractor/overlay: leaking a local field or retaining A's nickname must fail.
function cardOf(data: Record<string, unknown>) {
    const localKeys = new Set(["chaId", "type", "versions", "voicevoxConfig", ...Object.keys(local)]);
    return Object.fromEntries(Object.entries(data).filter(([key]) => !localKeys.has(key)));
}

async function setup(targetOverrides: Record<string, unknown> = {}) {
    const feed = createFeed();
    const lock = createLock();
    vi.spyOn(feeds, "createChangeFeed").mockReturnValueOnce(feed);
    vi.spyOn(locks, "createGenerationLock").mockReturnValueOnce(lock);
    const client = await createResourceTestClient();
    clients.push(client);
    const a = await client.create("characters", "a", {
        chaId: "a",
        ...targetCard,
        ...targetOverrides,
        ...local,
        versions: [oldEntry],
    });
    const b = await client.create("characters", "b", {
        chaId: "b",
        ...sourceCard,
        ...local,
        ttsMode: "voicevox",
        ttsSpeech: "B voice",
        ttsReadOnlyQuoted: false,
        oaiVoice: "nova",
        hfTTS: { model: "b-model", language: "en" },
        vits: { id: "b-vits" },
        supaMemory: false,
        supaMemoryOnCount: 0,
        structuredMemoryLanguage: "en",
        structuredMemoryInstructions: "B instructions",
        customNotificationMessage: "B is ready",
        remoteMedia: { allowed: ["b.example"], refused: [] },
        chatFolders: [],
        imported: false,
        notes: "B private note",
    });
    await client.create("characterVersions", "old", {
        id: "old",
        characterId: "a",
        label: "Earlier",
        createdAt: 1,
        card: sourceCard,
    });
    await body(
        await client.json("/api/resources/batch", {
            chats: ["a", "b"].flatMap((characterId) =>
                [
                    { id: "main", fmIndex: -1 },
                    { id: "trash", fmIndex: 0 },
                    ...(characterId === "a"
                        ? [{ id: "pinned", fmIndex: 0, characterVersionId: "old", loreOverrides: overrides }]
                        : []),
                ].map(({ id, ...fields }) => ({
                    characterId,
                    chatId: id,
                    baseRevision: null,
                    ops: [
                        {
                            op: "create",
                            chat: {
                                id,
                                name: `${characterId}/${id}`,
                                note: "Keep my note",
                                localLore: [],
                                memoryMode: "structuredMemory",
                                ...fields,
                                message: [{ chatId: "m", role: "user", data: `${characterId}/${id} transcript` }],
                            },
                        },
                    ],
                })),
            ),
        }),
    );
    for (const characterId of ["a", "b"]) {
        const read = await readAll(client);
        await body(
            await client.chatTrash("trash", {
                characterId,
                chatId: "trash",
                revision: chat(read, "trash", characterId).revision,
            }),
        );
    }
    const events: feeds.ChangeFeedEvent[] = [];
    feed.subscribe((event) => events.push(event));
    return {
        client,
        lock,
        events,
        a,
        b,
        merge: {
            targetChaId: "a",
            sourceChaId: "b",
            targetRevision: a,
            sourceRevision: b,
            snapshotLabel: "Before merge",
            existingChatsMode: "pinPrevious",
        },
        activate: { characterId: "a", versionId: "old", revision: a, snapshotLabel: "Before activation" },
        remove: { characterId: "a", versionId: "old", revision: a },
    };
}
type Fixture = Awaited<ReturnType<typeof setup>>;

async function readAll(client: ResourceTestClient) {
    const revisions = await body<ResourceRevisionListing>(await client.request("/api/resources/revisions"));
    const read = await body<ResourceReadRefsResult>(
        await client.json("/api/resources/read", {
            refs: revisions.resources.filter(({ kind }) => kind === "characters" || kind === "characterVersions"),
            chatCollections: ["a", "b"],
            chatSummaryCollections: ["a", "b"],
        }),
    );
    return { revisions, ...read };
}
type Read = Awaited<ReturnType<typeof readAll>>;
const record = (read: Read, id: string, kind = "characters") =>
    read.items.find((item) => item.kind === kind && item.id === id)!;
const data = (read: Read, id: string, kind = "characters") => record(read, id, kind).data as Record<string, unknown>;
const collection = (read: Read, characterId = "a") =>
    read.chatCollections!.find((item) => item.characterId === characterId)!;
const chat = (read: Read, id: string, characterId = "a") =>
    collection(read, characterId).chats.find((item) => item.id === id)!;

async function editChat(client: ResourceTestClient, id: string, set: Partial<Chat>, remove: string[] = []) {
    const current = chat(await readAll(client), id);
    await body(
        await client.json("/api/resources/batch", {
            chats: [
                {
                    characterId: "a",
                    chatId: id,
                    baseRevision: current.revision,
                    ops: [{ op: "meta", set, unset: remove } satisfies ChatOp],
                },
            ],
        }),
    );
}

async function refuse(f: Fixture, action: string, request: unknown, expected: unknown, status = 409, epoch?: string) {
    const before = await readAll(f.client);
    f.events.length = 0;
    const refusal = await body(await f.client.json(`/api/character-versions/${action}`, request, {}, epoch), status);
    expect(refusal).toEqual(expected);
    expect(await readAll(f.client)).toEqual(before);
    expect(f.events).toEqual([]);
    return refusal;
}

function orphanedChats(...ids: string[]) {
    return {
        error: "chatLoreOverrideOrphaned",
        chats: ids.map((chatId) => ({
            chatId,
            name: `a/${chatId}`,
            entries: [{ id: "old-only", name: "old-only" }],
        })),
        pruneToken: expect.any(String),
    };
}

function expectChatChange(before: ChatReadRecord, after: ChatReadRecord, fields: Partial<Chat>) {
    expect(after.revision).not.toBe(before.revision);
    expect(after).toEqual({ ...before, revision: after.revision, data: { ...before.data, ...fields } });
}

function expectArchive(before: Read, after: Read, answer: CharacterVersionMergeAnswer, label: string) {
    expect(answer).toEqual({
        characterId: "a",
        revision: record(after, "a").revision,
        version: {
            id: expect.any(String),
            label,
            characterVersion: data(before, "a").characterVersion ?? "",
            createdAt: NOW,
        },
    });
    expect(answer.revision).not.toBe(record(before, "a").revision);
    expect(answer.version.id).not.toBe("old");
    expect(data(after, "a").versions).toEqual([oldEntry, answer.version]);
    expect(data(after, answer.version.id, "characterVersions")).toEqual({
        id: answer.version.id,
        characterId: "a",
        label,
        createdAt: NOW,
        card: cardOf(data(before, "a")),
    });
    expect(record(after, "old", "characterVersions")).toEqual(record(before, "old", "characterVersions"));
}

function expectFrame(f: Fixture, after: Read, versionId: string, changedChats: string[], deleted = false) {
    expect(f.events).toHaveLength(1);
    const frame = f.events[0];
    expect(frame.type).toBe("change");
    if (frame.type !== "change") throw new Error("Expected a committed change");
    expect(frame.epoch).toBe(f.client.epoch);
    expect(frame.changes.resources).toHaveLength(2);
    expect(frame.changes.resources).toEqual(
        expect.arrayContaining([
            { kind: "characters", id: "a", revision: record(after, "a").revision },
            {
                kind: "characterVersions",
                id: versionId,
                revision: deleted ? null : record(after, versionId, "characterVersions").revision,
            },
        ]),
    );
    expect(frame.changes.chats ?? []).toHaveLength(changedChats.length);
    for (const id of changedChats) {
        const stored = chat(after, id);
        const summary = after
            .chatSummaryCollections!.find((entry) => entry.characterId === "a")!
            .chats.find((entry) => entry.id === id)!;
        expect(frame.changes.chats).toContainEqual({
            characterId: "a",
            id,
            revision: stored.revision,
            trashedAt: stored.trashedAt ?? null,
            summary,
        });
        expect(summary).toMatchObject({ id, fmIndex: stored.data!.fmIndex });
        if (stored.data!.characterVersionId) expect(summary.characterVersionId).toBe(stored.data!.characterVersionId);
        if (id === "trash") expect(summary.trashedAt).toBe(NOW);
    }
}

// A separate real writer seeds durable memory, which the app then reads through its own connection.
function withStore<T>(client: ResourceTestClient, action: (store: ReturnType<typeof createResourceStore>) => T): T {
    const store = createResourceStore({
        file: path.join(client.savePath, "data", "resources.sqlite"),
        kinds: createKindRegistry(DEFAULT_RESOURCE_KINDS),
    });
    try {
        return action(store);
    } finally {
        store.close();
    }
}

describe("character version lifecycle routes", () => {
    it("merges pinPrevious atomically, preserving head-local settings and the source while pinning active and trashed chats", async () => {
        const f = await setup();
        await editChat(f.client, "main", { loreOverrides: overrides });
        withStore(f.client, (store) =>
            store.memory.write(
                "b",
                "main",
                {
                    epoch: f.client.epoch,
                    baseRevision: store.memory.readContents("b", "main")!.revision,
                },
                { threads: [{ id: "source-thread", title: "B remembers this", who: [], state: "open" }] },
            ),
        );
        const memoryPath = "/api/memory/structured/b/main/threads";
        const memoryBefore = await body(await f.client.request(memoryPath));
        expect(memoryBefore.threads).toEqual([
            { id: "source-thread", title: "B remembers this", who: [], state: "open" },
        ]);
        const before = await readAll(f.client);
        f.events.length = 0;
        const answer = await body<CharacterVersionMergeAnswer>(
            await f.client.json("/api/character-versions/merge", f.merge),
        );
        const after = await readAll(f.client);
        expectArchive(before, after, answer, "Before merge");
        expect(data(after, "a")).toEqual({
            ...data(before, "a"),
            ...cardOf(data(before, "b")),
            versions: [oldEntry, answer.version],
            nickname: undefined,
        });
        expect(data(after, "a")).not.toHaveProperty("nickname");
        for (const id of ["main", "trash"])
            expectChatChange(chat(before, id), chat(after, id), { characterVersionId: answer.version.id });
        expect(chat(after, "pinned")).toEqual(chat(before, "pinned"));
        expect(collection(after).order).toEqual(collection(before).order);
        expect(collection(after).chats).toHaveLength(3);
        expect(JSON.stringify(record(after, "b"))).toBe(JSON.stringify(record(before, "b")));
        expect(JSON.stringify(collection(after, "b"))).toBe(JSON.stringify(collection(before, "b")));
        expect(await body(await f.client.request(memoryPath))).toEqual(memoryBefore);
        expectFrame(f, after, answer.version.id, ["main", "trash"]);
    });

    it("rolls back the displaced card, head and pins when pinning the trashed chat fails", async () => {
        const f = await setup();
        const before = await readAll(f.client);
        const cursor = async () => (await body(await f.client.readKinds("characters"))).cursor;
        const previousCursor = await cursor();
        expect(previousCursor).toEqual(expect.any(Number));
        const merge = () => f.client.json("/api/character-versions/merge", f.merge);

        // Surface the injected SQLite error on this test app so an unrelated 500 cannot pass.
        f.client.app.onError((error, c) => c.text(error.message, 500));
        using db = new DatabaseSync(path.join(f.client.savePath, "data", "resources.sqlite"));
        db.exec(`CREATE TRIGGER fail_pin BEFORE UPDATE ON chatMetadata
            WHEN OLD.chatSeq = (SELECT seq FROM chats WHERE characterId = 'a' AND id = 'trash')
            BEGIN SELECT RAISE(ABORT, 'failed to pin trashed chat'); END`);
        try {
            const failed = await merge();
            expect(failed.status).toBe(500);
            expect(await failed.text()).toContain("failed to pin trashed chat");
        } finally {
            db.exec("DROP TRIGGER fail_pin");
        }

        expect(await readAll(f.client)).toEqual(before);
        expect(await cursor()).toBe(previousCursor);
        expect(f.events).toEqual([]);
        const answer = await body<CharacterVersionMergeAnswer>(await merge());
        const after = await readAll(f.client);
        expectArchive(before, after, answer, "Before merge");
        expectFrame(f, after, answer.version.id, ["main", "trash"]);
    });

    it("merges followLatest without pruning and remaps greetings by text, using the first match and retaining unmatched indices", async () => {
        const f = await setup();
        await body(
            await f.client.json("/api/resources/batch", {
                chats: [
                    { id: "repeated", fmIndex: 2 },
                    { id: "unmatched", fmIndex: 1 },
                ].map(({ id, fmIndex }) => ({
                    characterId: "a",
                    chatId: id,
                    baseRevision: null,
                    ops: [{ op: "create", chat: { name: id, fmIndex } }],
                })),
            }),
        );
        await editChat(f.client, "main", { loreOverrides: [overrides[0]] });
        const before = await readAll(f.client);
        f.events.length = 0;
        const answer = await body<CharacterVersionMergeAnswer>(
            await f.client.json("/api/character-versions/merge", { ...f.merge, existingChatsMode: "followLatest" }),
        );
        const after = await readAll(f.client);
        expectArchive(before, after, answer, "Before merge");
        for (const [id, fmIndex] of [
            ["main", 1],
            ["trash", -1],
            ["repeated", 0],
        ] as const) {
            expectChatChange(chat(before, id), chat(after, id), { fmIndex });
            expect(chat(after, id).data).not.toHaveProperty("characterVersionId");
        }
        expect(chat(after, "unmatched")).toEqual(chat(before, "unmatched"));
        expect(chat(after, "pinned")).toEqual(chat(before, "pinned"));
        expectFrame(f, after, answer.version.id, ["main", "trash", "repeated"]);
    });

    it("refuses all orphaned lore overrides without writes, then prunes only unpinned chats on merge", async () => {
        const f = await setup();
        await editChat(f.client, "main", { loreOverrides: overrides });
        const trash = chat(await readAll(f.client), "trash");
        await body(
            await f.client.chatTrash("restore", { characterId: "a", chatId: "trash", revision: trash.revision }),
        );
        await editChat(f.client, "trash", { loreOverrides: overrides });
        await body(
            await f.client.chatTrash("trash", {
                characterId: "a",
                chatId: "trash",
                revision: chat(await readAll(f.client), "trash").revision,
            }),
        );
        const request = { ...f.merge, existingChatsMode: "followLatest" };
        const { pruneToken } = await refuse(f, "merge", request, orphanedChats("main", "trash"));
        const before = await readAll(f.client);
        const answer = await body<CharacterVersionMergeAnswer>(
            await f.client.json("/api/character-versions/merge", { ...request, pruneToken }),
        );
        const after = await readAll(f.client);
        for (const [id, fmIndex] of [
            ["main", 1],
            ["trash", -1],
        ] as const)
            expectChatChange(chat(before, id), chat(after, id), { fmIndex, loreOverrides: [overrides[0]] });
        expect(chat(after, "pinned")).toEqual(chat(before, "pinned"));
        expectArchive(before, after, answer, "Before merge");
        expectFrame(f, after, answer.version.id, ["main", "trash"]);
    });

    it.each(["merge", "activate"])("requires a fresh review for new and edited overrides on %s", async (action) => {
        const f = await setup();
        const request = action === "merge" ? { ...f.merge, existingChatsMode: "followLatest" } : f.activate;
        const path = `/api/character-versions/${action}`;
        const trash = chat(await readAll(f.client), "trash");
        await body(
            await f.client.chatTrash("restore", { characterId: "a", chatId: "trash", revision: trash.revision }),
        );
        await editChat(f.client, "main", { loreOverrides: overrides });
        const first = await body(await f.client.json(path, request), 409);
        expect(first.chats).toEqual(orphanedChats("main").chats);

        await editChat(f.client, "trash", { loreOverrides: overrides });
        await refuse(
            f,
            action,
            { ...request, pruneOrphanedLoreOverrides: true },
            { error: "InvalidCharacterVersionRequest" },
            400,
        );
        const both = orphanedChats("main", "trash");
        const second = await refuse(f, action, { ...request, pruneToken: first.pruneToken }, both);
        expect(second.pruneToken).not.toBe(first.pruneToken);

        // The chat, entry ID and display name are unchanged, but the text to be discarded is new.
        await editChat(f.client, "main", {
            loreOverrides: [overrides[0], { entry: { ...lore("old-only"), content: "New custom text" }, off: false }],
        });
        const third = await refuse(f, action, { ...request, pruneToken: second.pruneToken }, both);
        expect(third.pruneToken).not.toBe(second.pruneToken);

        await editChat(f.client, "main", { note: "Unrelated edit" });
        await body(await f.client.json(path, { ...request, pruneToken: third.pruneToken }));
        const after = await readAll(f.client);
        expect(chat(after, "main").data).toMatchObject({ note: "Unrelated edit", loreOverrides: [overrides[0]] });
        expect(chat(after, "trash").data!.loreOverrides).toEqual([overrides[0]]);
        expect(chat(after, "pinned").data!.loreOverrides).toEqual(overrides);
    });

    it.each(["put", "batch put", "batch patch"] as const)(
        "keeps the stored version list through a %s of an older copy that still saves its other fields",
        async (mode) => {
            const f = await setup();
            const older = data(await readAll(f.client), "a").versions;
            const { version } = await body<CharacterVersionMergeAnswer>(
                await f.client.json("/api/character-versions/merge", f.merge),
            );
            const lists = [older, [], undefined, [oldEntry, version, { ...oldEntry, id: "never-listed" }]];
            for (const id of ["a", "b"]) {
                for (const [index, versions] of lists.entries()) {
                    const read = await readAll(f.client);
                    const before = data(read, id);
                    const edit = { notes: `Edit ${index}`, versions };
                    const patch = {
                        set: { notes: edit.notes, ...(versions ? { versions } : {}) },
                        ...(versions ? {} : { remove: ["versions"] }),
                    };
                    const op = {
                        baseRevision: record(read, id).revision,
                        ...(mode === "batch patch" ? { patch } : { data: { ...before, ...edit } }),
                    };
                    await body(
                        mode === "put"
                            ? await f.client.put("characters", id, op)
                            : await f.client.batch([{ kind: "characters", id, ...op }]),
                    );
                    const saved = data(await readAll(f.client), id);
                    expect(saved).toEqual({ ...before, notes: edit.notes });
                    expect(saved.versions).toEqual(id === "a" ? [oldEntry, version] : undefined);
                }
            }
        },
    );

    it("records the edited version in the snapshot list without changing the snapshot's card", async () => {
        const f = await setup({ additionalData: { character_version: "Edited" } });
        const answer = await body<CharacterVersionMergeAnswer>(
            await f.client.json("/api/character-versions/merge", f.merge),
        );
        const after = await readAll(f.client);
        expect(answer.version.characterVersion).toBe("Edited");
        expect(data(after, "a").versions).toEqual([oldEntry, answer.version]);
        expect(data(after, answer.version.id, "characterVersions").card).toMatchObject({
            characterVersion: "1",
            additionalData: { character_version: "Edited" },
        });
    });

    it("activates with pinning, archives the displaced head last and retains the promoted snapshot and its pinned chat", async () => {
        const f = await setup({ characterVersion: undefined });
        await editChat(f.client, "main", { loreOverrides: overrides });
        const before = await readAll(f.client);
        f.events.length = 0;
        const answer = await body<CharacterVersionMergeAnswer>(
            await f.client.json("/api/character-versions/activate", { ...f.activate, pinUnpinnedChats: true }),
        );
        const after = await readAll(f.client);
        expectArchive(before, after, answer, "Before activation");
        expect(cardOf(data(after, "a"))).toEqual(cardOf(data(before, "b")));
        expect(data(after, "a")).toMatchObject(local);
        for (const id of ["main", "trash"])
            expectChatChange(chat(before, id), chat(after, id), { characterVersionId: answer.version.id });
        expect(chat(after, "pinned")).toEqual(chat(before, "pinned"));
        expectFrame(f, after, answer.version.id, ["main", "trash"]);
    });

    it("activates without pinning under the greeting and orphan rules, including explicit pruning", async () => {
        const f = await setup();
        await editChat(f.client, "main", { loreOverrides: overrides });
        const { pruneToken } = await refuse(f, "activate", f.activate, orphanedChats("main"));
        const before = await readAll(f.client);
        const answer = await body<CharacterVersionMergeAnswer>(
            await f.client.json("/api/character-versions/activate", {
                ...f.activate,
                pruneToken,
            }),
        );
        const after = await readAll(f.client);
        expectArchive(before, after, answer, "Before activation");
        expect(cardOf(data(after, "a"))).toEqual(cardOf(data(before, "b")));
        expectChatChange(chat(before, "main"), chat(after, "main"), { fmIndex: 1, loreOverrides: [overrides[0]] });
        expectChatChange(chat(before, "trash"), chat(after, "trash"), { fmIndex: -1 });
        expect(chat(after, "pinned")).toEqual(chat(before, "pinned"));
        expectFrame(f, after, answer.version.id, ["main", "trash"]);
        // A second activation needs no pruning: follow the archived head back to its original greetings.
        f.events.length = 0;
        const back = await body<CharacterVersionMergeAnswer>(
            await f.client.json("/api/character-versions/activate", {
                ...f.activate,
                versionId: answer.version.id,
                revision: answer.revision,
            }),
        );
        const restored = await readAll(f.client);
        expect(cardOf(data(restored, "a"))).toEqual(cardOf(data(before, "a")));
        expectChatChange(chat(after, "main"), chat(restored, "main"), { fmIndex: -1 });
        expectChatChange(chat(after, "trash"), chat(restored, "trash"), { fmIndex: 0 });
        expect(data(restored, "a").versions).toEqual([oldEntry, answer.version, back.version]);
        expectFrame(f, restored, back.version.id, ["main", "trash"]);
    });

    it("deletes only unreferenced snapshots, counting both active and trashed pins and publishing a tombstone", async () => {
        const f = await setup();
        const trash = chat(await readAll(f.client), "trash");
        await body(
            await f.client.chatTrash("restore", { characterId: "a", chatId: "trash", revision: trash.revision }),
        );
        await editChat(f.client, "trash", { characterVersionId: "old" });
        await body(
            await f.client.chatTrash("trash", {
                characterId: "a",
                chatId: "trash",
                revision: chat(await readAll(f.client), "trash").revision,
            }),
        );
        await refuse(f, "delete", f.remove, { error: "versionInUse", chatCount: 2 });
        await editChat(f.client, "pinned", {}, ["characterVersionId"]);
        await refuse(f, "delete", f.remove, { error: "versionInUse", chatCount: 1 });
        await body(
            await f.client.chatTrash("restore", {
                characterId: "a",
                chatId: "trash",
                revision: chat(await readAll(f.client), "trash").revision,
            }),
        );
        await editChat(f.client, "trash", {}, ["characterVersionId"]);
        const before = await readAll(f.client);
        f.events.length = 0;
        const answer = await body(await f.client.json("/api/character-versions/delete", f.remove));
        const after = await readAll(f.client);
        expect(answer).toEqual({ characterId: "a", revision: record(after, "a").revision });
        expect(answer.revision).not.toBe(f.a);
        expect(data(after, "a")).toEqual({ ...data(before, "a"), versions: [] });
        expect(after.chatCollections).toEqual(before.chatCollections);
        expect(record(after, "b")).toEqual(record(before, "b"));
        expect(
            (await body<ResourceReadRefsResult>(await f.client.readRefs([{ kind: "characterVersions", id: "old" }])))
                .items,
        ).toEqual([{ kind: "characterVersions", id: "old", revision: null, data: null }]);
        expectFrame(f, after, "old", [], true);
        await refuse(
            f,
            "delete",
            { ...f.remove, revision: answer.revision },
            { error: "characterVersionGone", versionId: "old" },
        );
    });

    it("requires valid bodies, the current epoch and an open maintenance gate on all three routes", async () => {
        const f = await setup();
        for (const [action, request] of [
            ["merge", f.merge],
            ["activate", f.activate],
            ["delete", f.remove],
        ] as const) {
            for (const invalid of [
                {},
                [],
                { ...request, extra: true },
                { ...request, ...("targetRevision" in request ? { targetRevision: 1 } : { revision: 1 }) },
            ]) {
                await refuse(f, action, invalid, { error: "InvalidCharacterVersionRequest" }, 400);
            }
            const before = await readAll(f.client);
            f.events.length = 0;
            expect(
                await body(await f.client.json(`/api/character-versions/${action}`, request, {}, "old-epoch"), 412),
            ).toMatchObject({ error: "EpochMismatch", epoch: f.client.epoch });
            await f.client.context.snapshots.withMaintenance(async () => {
                expect((await f.client.json(`/api/character-versions/${action}`, request)).status).toBe(503);
            });
            expect(await readAll(f.client)).toEqual(before);
            expect(f.events).toEqual([]);
        }
        for (const invalid of [
            { ...f.merge, sourceChaId: "a" },
            { ...f.merge, existingChatsMode: "copy" },
            { ...f.merge, pruneToken: true },
            { ...f.activate, pruneToken: true },
            { ...f.activate, pinUnpinnedChats: "true" },
        ])
            await refuse(
                f,
                "existingChatsMode" in invalid ? "merge" : "activate",
                invalid,
                { error: "InvalidCharacterVersionRequest" },
                400,
            );
    });

    it("refuses stale, missing and trashed characters and archived groups without changing stored state", async () => {
        const f = await setup();
        const staleA = f.a;
        const staleB = f.b;
        for (const id of ["a", "b"]) {
            const current = record(await readAll(f.client), id);
            const saved = await body<{ revision: string }>(
                await f.client.put("characters", id, {
                    baseRevision: current.revision,
                    data: { ...data(await readAll(f.client), id), name: `Edited ${id}` },
                }),
            );
            if (id === "a") {
                f.merge.targetRevision = saved.revision;
                f.activate.revision = saved.revision;
                f.remove.revision = saved.revision;
            } else f.merge.sourceRevision = saved.revision;
        }
        await refuse(f, "merge", { ...f.merge, targetRevision: staleA }, { error: "stale" });
        await refuse(f, "merge", { ...f.merge, sourceRevision: staleB }, { error: "stale" });
        for (const key of ["targetChaId", "sourceChaId"])
            await refuse(f, "merge", { ...f.merge, [key]: "missing" }, { error: "stale" });
        for (const [action, request] of [
            ["activate", f.activate],
            ["delete", f.remove],
        ] as const) {
            await refuse(f, action, { ...request, revision: staleA }, { error: "stale" });
            await refuse(f, action, { ...request, characterId: "missing" }, { error: "stale" });
        }
        const group = await f.client.create("characters", "group", { chaId: "group", type: "group", characters: [] });
        await refuse(
            f,
            "merge",
            { ...f.merge, sourceChaId: "group", sourceRevision: group },
            { error: "groupArchived" },
        );
        await refuse(
            f,
            "merge",
            { ...f.merge, targetChaId: "group", targetRevision: group },
            { error: "groupArchived" },
        );
        await refuse(
            f,
            "activate",
            { ...f.activate, characterId: "group", revision: group },
            { error: "groupArchived" },
        );
        for (const characterId of ["a", "b"]) {
            const revision = record(await readAll(f.client), characterId).revision;
            const marked = await body(await f.client.json("/api/character-trash/trash", { characterId, revision }));
            const merge = {
                ...f.merge,
                targetRevision: record(await readAll(f.client), "a").revision,
                sourceRevision: record(await readAll(f.client), "b").revision,
            };
            await refuse(f, "merge", merge, { error: "stale" });
            if (characterId === "a")
                for (const [action, request] of [
                    ["activate", f.activate],
                    ["delete", f.remove],
                ] as const)
                    await refuse(f, action, { ...request, revision: marked.revision }, { error: "stale" });
            await body(await f.client.json("/api/character-trash/restore", { characterId, revision: marked.revision }));
        }
    });

    it("refuses merge and activation while either named character has a job, generation lock or stored rebuild, including trashed chats", async () => {
        const f = await setup();
        for (const characterId of ["a", "b"]) {
            const check = async () => {
                await refuse(f, "merge", f.merge, { error: "generating" });
                if (characterId === "a") await refuse(f, "activate", f.activate, { error: "generating" });
            };
            const held = {
                characterId,
                chatId: "main",
                jobId: "job",
                kind: "send",
                clientId: "tab",
                startedAt: NOW,
                at: NOW,
            } satisfies GenerationProgressEntry;
            const jobs = vi.spyOn(f.client.context.generationJobs, "generationSnapshot").mockReturnValue([held]);
            try {
                await check();
            } finally {
                jobs.mockRestore();
            }
            f.lock.addToken("token");
            f.lock.acquire(
                { characterId, chatId: "trash", messageId: "m" },
                { jobId: "job", generationId: "generation", token: "token" },
            );
            try {
                await check();
            } finally {
                f.lock.endJob("token");
            }
            withStore(f.client, (store) =>
                store.memory.rebuild.begin(
                    characterId,
                    "trash",
                    { epoch: f.client.epoch, mode: "rebuild", plan: [["m"]] },
                    {},
                ),
            );
            try {
                await check();
            } finally {
                withStore(f.client, (store) => store.memory.rebuild.abandon(characterId, "trash", f.client.epoch));
            }
        }
        // The same revisions remain usable once the holds are released.
        await body(await f.client.json("/api/character-versions/merge", f.merge));
    });

    it("refuses activation of unlisted, missing or foreign snapshots and unlists a foreign snapshot without deleting it", async () => {
        const f = await setup();
        await f.client.create("characterVersions", "unlisted", {
            id: "unlisted",
            characterId: "a",
            label: "Unlisted",
            createdAt: 1,
            card: sourceCard,
        });
        await refuse(
            f,
            "activate",
            { ...f.activate, versionId: "unlisted" },
            { error: "characterVersionGone", versionId: "unlisted" },
        );
        await refuse(
            f,
            "delete",
            { ...f.remove, versionId: "unlisted" },
            { error: "characterVersionGone", versionId: "unlisted" },
        );
        const old = record(await readAll(f.client), "old", "characterVersions");
        await body(await f.client.remove("characterVersions", "old", `?baseRevision=${old.revision}`));
        await refuse(f, "activate", f.activate, { error: "characterVersionGone", versionId: "old" });
        await f.client.create("characterVersions", "old", {
            id: "old",
            characterId: "b",
            label: "Foreign",
            createdAt: 1,
            card: sourceCard,
        });
        await refuse(f, "activate", f.activate, { error: "characterVersionGone", versionId: "old" });

        await editChat(f.client, "pinned", {}, ["characterVersionId"]);
        const before = await readAll(f.client);
        expect(data(before, "old", "characterVersions").characterId).toBe("b");
        f.events.length = 0;
        const answer = await body(await f.client.json("/api/character-versions/delete", f.remove));
        const after = await readAll(f.client);
        expect(data(after, "a")).toEqual({ ...data(before, "a"), versions: [] });
        expect(answer).toEqual({ characterId: "a", revision: record(after, "a").revision });
        expect(answer.revision).not.toBe(f.a);
        expect(record(after, "old", "characterVersions")).toEqual(record(before, "old", "characterVersions"));
        expect(record(after, "b")).toEqual(record(before, "b"));
        expect(f.events).toMatchObject([
            {
                type: "change",
                changes: {
                    resources: [{ kind: "characters", id: "a", revision: answer.revision }],
                    chats: [],
                    chatOrders: [],
                },
            },
        ]);
    });
});
