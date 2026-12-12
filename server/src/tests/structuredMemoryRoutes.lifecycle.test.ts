// @vitest-environment node
import path from "node:path";
import type http from "node:http";
import { serve } from "@hono/node-server";
import { WebSocket } from "ws";
import type { EventFeedFrame } from "../../../shared/events.ts";
import { Worker } from "node:worker_threads";
import { DatabaseSync } from "node:sqlite";
import {
    ADOPTED_WRITER_RUN,
    isSealedHypaV3Data,
    reconcileMemoryEvents,
    writerPaused,
} from "../../../shared/structuredMemory.ts";
import { expect, it, vi } from "vitest";
import type { RunningJob } from "../jobs/generationJobs.ts";
import { loadJobScope, memorySettingsFingerprint, memoryTokenPolicy } from "../jobs/jobScope.ts";
import type { StructuredMemoryTaskInput } from "../../../shared/jobs.ts";
import type { Chat, Message } from "../../../shared/database.ts";
import type { MemoryEvent, MemoryPage, MemoryThread } from "../../../shared/structuredMemory.ts";
import { createKindRegistry, DEFAULT_RESOURCE_KINDS } from "../data/kinds.ts";
import { messageSourceHash } from "../data/memoryStore.ts";
import { changeSection, newScenePage, type PageChanges } from "../prompt/memory/structured/pages.ts";
import { memoryKinds, writeMemory } from "./memoryFixtures.ts";
import { allowListenerOrigin } from "./testSupport.ts";
import {
    cleanups,
    characterId,
    chatId,
    base,
    missingChatBase,
    chat,
    page,
    event,
    chapter,
    answer,
    server,
    memorySnapshot,
    storeAdoptionChat,
    run,
    deferred,
    bindChat,
    importPageFile,
    setupStructuredMemoryRoutes,
} from "./structuredMemoryRoutesHarness.ts";

async function inheritanceServer(branch: boolean) {
    const s = await server();
    const messages: Message[] = [
        { chatId: "early", role: "char", data: "The gate is closed." },
        { chatId: "late", role: "char", data: "The gate opens." },
    ];
    s.store.applyChanges({
        chats: [
            { id: "other", message: messages },
            { id: chatId, message: branch ? messages.slice(0, 1) : messages },
        ].map(({ id, message }) => ({
            characterId,
            chatId: id,
            baseRevision: s.store.chatRevision(characterId, id),
            ops: [{ op: "append" as const, anchor: { end: true as const }, messages: message }],
        })),
    });
    const events = messages.map((m, index) => ({
        ...event(m.chatId!),
        sources: [{ messageId: m.chatId!, index, hash: messageSourceHash(m) }],
    }));
    const changes: PageChanges = new Map();
    let p: MemoryPage = { ...page("gate"), sections: [] };
    events.forEach((e, index) => {
        changeSection(
            changes,
            p,
            { heading: "Facts", body: messages[index].data, kind: "change" },
            {
                eventId: e.id,
                sources: e.sources,
                at: index + 1,
                newId: () => `history-${index}`,
            },
        );
        p = changes.get(p.id)!.page;
    });
    // The source's event insert revision differs from the destination's first write.
    writeMemory(s.store, characterId, "other", { pages: [p] });
    writeMemory(s.store, characterId, "other", {
        pages: [p],
        events,
        threads: [{ id: "promise", title: "Return", who: ["gate"], state: "open", openedBy: "early" }],
        runs: [run("source-log", "recorded")],
    });
    return { ...s, events, p };
}

setupStructuredMemoryRoutes();

it("adopts stored summaries without a body or a new run, preserves the chat and its unsealed reads, and repeats without writing", async () => {
    const s = await server();
    const hypaV3Data = {
        summaries: [
            {
                text: `At 3.5 miles, we stopped. ${"Detail. ".repeat(150)}`,
                chatMemos: [null, "m1", "m0", "m1"],
                isImportant: true,
            },
            { text: "Lost evidence.", chatMemos: ["gone", "m1"], isImportant: false },
        ],
    };
    storeAdoptionChat(s, hypaV3Data);
    const failed = run("failed-before-adoption");
    const initial = s.write({ runs: [failed] });
    const stored = s.store.readChatSource(characterId, chatId);
    const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
    const ui = kinds.get("ui")!;
    const row = s.store.get(ui, "main")!;
    s.store.put(ui, "main", { ...(row.data as object), memoryAlgorithmType: "structuredMemory" }, row.revision);

    const result = await answer(await s.request(`${base}/adopt`, { method: "POST" }));
    expect(result).toEqual({ revision: expect.any(String), adopted: 2, stale: 1 });
    expect(result.revision).not.toBe(initial);
    const packed = await answer(await s.request(`${base}/package`));
    const [whole, stale] = packed.events as MemoryEvent[];
    const sources = stored.data!.message.map((m: Message, index: number) => ({
        messageId: m.chatId!,
        hash: messageSourceHash(m),
        index,
    }));
    expect(packed).toEqual({
        revision: result.revision,
        pages: [],
        events: [
            {
                ...event(whole.id, hypaV3Data.summaries[0].text),
                title: "At 3.5 miles, we stopped.",
                storyTime: { text: "" },
                sources,
                writerRun: ADOPTED_WRITER_RUN,
                createdRevision: 2,
                pinned: true,
            },
            {
                ...event(stale.id, "Lost evidence."),
                title: "Lost evidence.",
                storyTime: { text: "" },
                sources: [sources[1], { messageId: "gone", hash: null, index: null }],
                status: "stale",
                staleReason: "missing",
                writerRun: ADOPTED_WRITER_RUN,
                createdRevision: 2,
            },
        ],
        next: null,
    });
    expect(whole.id).not.toBe(stale.id);
    expect(reconcileMemoryEvents(packed.events, stored.data!.message, messageSourceHash)).toEqual(packed.events);
    expect(memorySnapshot(s, chatId).records.runs).toEqual([failed]);
    expect(s.store.readChatSource(characterId, chatId)).toEqual(stored);
    const read = await answer(await s.json("/api/resources/read", { chats: [{ characterId, id: chatId }] }));
    const overlay = s.store.readRefs([], { chats: [{ characterId, id: chatId }], memoryProjection: true });
    for (const data of [read.chats[0].data, overlay.chats[0].data]) {
        expect(data?.hypaV3Data).toEqual(hypaV3Data);
        expect(isSealedHypaV3Data(data?.hypaV3Data)).toBe(false);
    }
    const adopted = memorySnapshot(s, chatId);
    expect(await answer(await s.request(`${base}/adopt`, { method: "POST" }))).toEqual({
        revision: result.revision,
        adopted: 0,
        stale: 0,
    });
    expect(memorySnapshot(s, chatId)).toEqual(adopted);
    expect(s.store.readChatSource(characterId, chatId)).toEqual(stored);
});

it("writes nothing when adoption finds an existing page, event, thread, or fact", async () => {
    for (const existing of [
        { pages: [page("existing")] },
        { events: [event("existing")] },
        { threads: [{ id: "existing", title: "Return", who: [], state: "open" as const }] },
        {
            facts: [
                {
                    id: "existing",
                    fact: "The gate opens at dusk.",
                    visibility: "common" as const,
                    holders: [],
                    quote: "",
                    provenance: [],
                    sources: [],
                    locked: false,
                    updatedAt: 1,
                },
            ],
        },
    ]) {
        const s = await server();
        storeAdoptionChat(s, { summaries: [{ text: "Adoptable.", chatMemos: ["m0", "m1"], isImportant: false }] });
        s.write(existing);
        expect((await answer(await s.request(base))).adoption.adoptable).toBe(0);
        const before = memorySnapshot(s, chatId);
        const stored = s.store.readChatSource(characterId, chatId);
        expect(await answer(await s.request(`${base}/adopt`, { method: "POST" }))).toEqual({
            revision: before.contents.revision,
            adopted: 0,
            stale: 0,
        });
        expect(memorySnapshot(s, chatId)).toEqual(before);
        expect(s.store.readChatSource(characterId, chatId)).toEqual(stored);
    }
});

it("moves no memory revision when the stored chat has no adoptable summary text", async () => {
    const s = await server();
    for (const data of [
        undefined,
        { summaries: [] },
        { summaries: [{ text: " \n\t", chatMemos: ["m0"], isImportant: false }] },
    ]) {
        storeAdoptionChat(s, data);
        const before = memorySnapshot(s, chatId);
        const stored = s.store.readChatSource(characterId, chatId);
        expect(await answer(await s.request(`${base}/adopt`, { method: "POST" }))).toEqual({
            revision: before.contents.revision,
            adopted: 0,
            stale: 0,
        });
        expect(memorySnapshot(s, chatId)).toEqual(before);
        expect(s.store.readChatSource(characterId, chatId)).toEqual(stored);
    }
});

it("refuses adoption for another epoch, a missing chat, or an invalid resource id without writing", async () => {
    const s = await server();
    storeAdoptionChat(s, { summaries: [{ text: "Adoptable.", chatMemos: ["m0"], isImportant: false }] });
    const before = memorySnapshot(s, chatId);
    const stored = s.store.readChatSource(characterId, chatId);
    expect(await answer(await s.request(`${base}/adopt`, { method: "POST" }, "another-epoch"), 412)).toEqual({
        error: "EpochMismatch",
        epoch: s.epoch,
    });
    expect(
        await answer(
            await s.request(`${base.replace(encodeURIComponent(chatId), "absent")}/adopt`, { method: "POST" }),
            404,
        ),
    ).toMatchObject({ reason: "chatGone" });
    for (const id of [characterId, chatId]) {
        await answer(await s.request(`${base.replace(encodeURIComponent(id), "%00")}/adopt`, { method: "POST" }), 400);
    }
    expect(memorySnapshot(s, chatId)).toEqual(before);
    expect(s.store.readChatSource(characterId, chatId)).toEqual(stored);
});

it("fences adoption behind an admitted job and adopts after the fence falls", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const entered = deferred();
    const release = deferred();
    const s = await server({
        generationRunner: async (job) => {
            entered.resolve();
            await release.promise;
            job.emit({ type: "done", revision: job.context.chatRevision });
        },
    });
    storeAdoptionChat(s, { summaries: [{ text: "Adoptable.", chatMemos: ["m0", "m1"], isImportant: false }] });
    const context = bindChat(s);
    await answer(
        await s.json("/api/generations", {
            kind: "command",
            clientId: "tab",
            context,
            command: { type: "button", data: "" },
        }),
    );
    await entered.promise;
    const before = memorySnapshot(s, chatId);
    const stored = s.store.readChatSource(characterId, chatId);
    try {
        expect(await answer(await s.request(`${base}/adopt`, { method: "POST" }), 409)).toMatchObject({
            reason: "fenced",
        });
        expect(memorySnapshot(s, chatId)).toEqual(before);
        expect(s.store.readChatSource(characterId, chatId)).toEqual(stored);
    } finally {
        release.resolve();
        await s.context.generationJobs.drain();
    }
    expect(await answer(await s.request(`${base}/adopt`, { method: "POST" }))).toEqual({
        revision: expect.any(String),
        adopted: 1,
        stale: 0,
    });
});

it.each([false, true])(
    "inherits server records for branch=%s once, with no source runs or later branch body",
    async (branch) => {
        const s = await inheritanceServer(branch);
        const sourceBefore = memorySnapshot(s, "other");
        const initial = s.store.memory.readContents(characterId, chatId)!.revision;
        const inherited = await answer(await s.json(`${base}/inherit`, { sourceChatId: "other" }));
        expect(inherited).toEqual({ revision: expect.any(String), inherited: true });
        expect(inherited.revision).not.toBe(initial);
        const expectedPage = branch
            ? {
                  ...s.p,
                  sections: [
                      {
                          heading: "Facts",
                          body: "The gate is closed.",
                          provenance: ["early"],
                          sources: s.events[0].sources,
                          locked: false,
                          updatedAt: 2,
                      },
                  ],
                  history: [s.p.history[0]],
              }
            : s.p;
        expect(await answer(await s.request(`${base}/package`))).toEqual({
            revision: inherited.revision,
            pages: [expectedPage],
            events: (branch ? s.events.slice(0, 1) : s.events).map((e) => ({ ...e, createdRevision: 1 })),
            next: null,
        });
        expect(await answer(await s.request(`${base}/records/threads/promise`))).toEqual({
            revision: inherited.revision,
            data: { id: "promise", title: "Return", who: ["gate"], state: "open", openedBy: "early" },
        });
        expect(await answer(await s.request(`${base}/runs`))).toEqual({
            revision: inherited.revision,
            logGeneration: 0,
            total: 0,
            summary: {
                totalRuns: 0,
                inputTokens: 0,
                outputTokens: 0,
                durationMs: 0,
                failedRuns: 0,
                deferredRuns: 0,
                detailedRuns: 0,
                byKind: {},
                byStage: {},
            },
            runs: [],
            next: null,
        });
        expect(memorySnapshot(s, "other")).toEqual(sourceBefore);
        const copied = memorySnapshot(s, chatId);
        writeMemory(s.store, characterId, "other", { pages: [page("new-source-page")] });
        expect(await answer(await s.json(`${base}/inherit`, { sourceChatId: "other" }))).toEqual({
            revision: inherited.revision,
            inherited: false,
        });
        expect(memorySnapshot(s, chatId)).toEqual(copied);
    },
);

it.each(["branch", "tail deletion", "full copy"])(
    "keeps converted relationships restorable with their standing at the time of a %s",
    async (operation) => {
        const s = await inheritanceServer(operation === "branch");
        const source = base.replace(encodeURIComponent(chatId), "other");
        const ada: MemoryPage = { ...page("ada"), type: "character", title: "Ada", sections: [] };
        const ben: MemoryPage = {
            ...page("ben"),
            type: "character",
            title: "Benjamin",
            aliases: ["Ben"],
            sections: [],
        };
        const changes: PageChanges = new Map();
        const heading = "relationships";
        for (const [index, body] of ["- Ben: Acquaintance\n- Cora: Guide", "- Ben: Friend\n- Dana: Rival"].entries()) {
            const { id, sources } = s.events[index];
            changeSection(
                changes,
                changes.get(ada.id)?.page ?? ada,
                { heading, body, kind: index === 0 ? "create" : "change" },
                { eventId: id, sources, at: index + 1, newId: () => `legacy-${id}` },
            );
        }
        const revision = writeMemory(s.store, characterId, "other", { pages: [changes.get(ada.id)!.page, ben] });
        const added = await answer(
            await s.json(`${source}/edits`, {
                revision,
                edit: {
                    kind: "relationshipAdd",
                    pageId: ada.id,
                    target: { kind: "name", name: "Guard" },
                    standing: "Ally",
                },
            }),
        );
        const [friend, rival, guard] = added.data.relationships;
        expect(friend.target.pageId).toBe(ben.id);
        if (operation === "tail deletion") {
            await answer(
                await s.json("/api/resources/batch", {
                    chats: [
                        {
                            characterId,
                            chatId: "other",
                            baseRevision: s.store.chatRevision(characterId, "other"),
                            ops: [{ op: "remove", ids: ["late"], retract: true }],
                        },
                    ],
                }),
            );
        } else {
            expect((await answer(await s.json(`${base}/inherit`, { sourceChatId: "other" }))).inherited).toBe(true);
        }

        const route = operation === "tail deletion" ? source : base;
        const { pages, events } = await answer(await s.request(`${route}/package?includeTrash=1`));
        const destination = await server();
        const restored = await answer(await destination.json(`${base}/restore`, { pages, events, threads: [] }));
        expect(restored.restored).toBe(true);
        const saved = destination.store.memory.readRecord(characterId, chatId, "pages", ada.id)!.data;
        expect(saved.sections).toEqual([]);
        if (operation === "full copy") {
            expect(saved.relationships).toEqual([friend, rival, guard]);
        } else {
            expect(saved.relationships).toHaveLength(3);
            expect(saved.relationships).toEqual(
                expect.arrayContaining([
                    expect.objectContaining({
                        id: friend.id,
                        target: friend.target,
                        standing: "Acquaintance",
                        provenance: ["early"],
                        sources: s.events[0].sources,
                    }),
                    expect.objectContaining({ target: { kind: "name", name: "Cora" }, standing: "Guide" }),
                    guard,
                ]),
            );
        }
    },
);

it("a branch copies whole chapters with their original marks after event edits and retractions", async () => {
    const s = await inheritanceServer(true);
    const [early, late] = s.events;
    const edited = { ...event("edited"), sources: early.sources };
    const crossing = { ...event("crossing"), sources: early.sources };
    writeMemory(s.store, characterId, "other", { events: [edited, crossing] });
    const whole = chapter(early, edited);
    const cut = chapter(crossing, late);
    for (const row of [cut, whole]) s.store.memory.chapters.add(characterId, "other", s.epoch, row);
    writeMemory(s.store, characterId, "other", {
        events: [
            { ...early, status: "retracted" },
            { ...edited, summary: "A correction written after the chapter." },
        ],
    });

    const inherited = await answer(await s.json(`${base}/inherit`, { sourceChatId: "other" }));
    expect(inherited.inherited).toBe(true);
    const listed = await answer(await s.request(`${base}/chapters`));
    expect(listed).toEqual({ revision: inherited.revision, chapters: [{ ...whole, id: expect.any(String) }] });
    expect([whole.id, cut.id]).not.toContain(listed.chapters[0].id);
});

it("skips populated chats, prunes orphaned chapters on empty checkpoint load, and copies current chapters on re-inherit", async () => {
    const s = await inheritanceServer(false);
    const [early, late] = s.events;
    const original = chapter(early);
    const later = chapter(late);
    const chapters = s.store.memory.chapters;
    const checkpoint = s.store.checkpoints.save(characterId, chatId, "Empty memory", "manual")!;
    const inherit = async () => answer(await s.json(`${base}/inherit`, { sourceChatId: "other" }));
    const list = async () => answer(await s.request(`${base}/chapters`));

    chapters.add(characterId, "other", s.epoch, original);
    const first = await inherit();
    const listed = await list();
    expect(listed).toEqual({ revision: first.revision, chapters: [{ ...original, id: expect.any(String) }] });

    chapters.add(characterId, "other", s.epoch, later);
    expect(await inherit()).toEqual({ revision: first.revision, inherited: false });
    expect(await list()).toEqual(listed);

    await answer(
        await s.json("/api/chat-checkpoints/load", {
            characterId,
            chatId,
            id: checkpoint.id,
            chatBaseRevision: s.store.chatRevision(characterId, chatId),
        }),
    );
    expect((await list()).chapters).toEqual([]);
    const extra = { ...event("extra"), sources: early.sources };
    writeMemory(s.store, characterId, "other", { events: [extra] });
    const expanded = chapter(extra, early);
    chapters.replace(characterId, "other", s.epoch, original.id, expanded);
    const restored = await inherit();
    expect(restored.inherited).toBe(true);
    const afterLoad = await list();
    expect(afterLoad.chapters).toHaveLength(2);
    expect(afterLoad).toEqual({
        revision: restored.revision,
        chapters: expect.arrayContaining([
            { ...expanded, id: expect.any(String) },
            { ...later, id: expect.any(String) },
        ]),
    });
});

it("rolls back records and chapters when a chapter insert fails and commits both on retry", async () => {
    const s = await inheritanceServer(true);
    const [early] = s.events;
    const original = chapter(early);
    s.store.memory.chapters.add(characterId, "other", s.epoch, original);
    const before = memorySnapshot(s, chatId);
    expect(before.records).toEqual({ pages: [], events: [], threads: [], runs: [] });
    const inherit = () => s.json(`${base}/inherit`, { sourceChatId: "other" });
    const listChapters = async () => answer(await s.request(`${base}/chapters`));
    const db = new DatabaseSync(path.join(s.savePath, "data", "resources.sqlite"));
    cleanups.push(() => db.close());
    db.exec(
        "CREATE TRIGGER refuse_copy BEFORE INSERT ON memory_chapters BEGIN SELECT RAISE(ABORT, 'copy refused'); END;",
    );

    expect((await inherit()).status).toBe(500);
    expect(memorySnapshot(s, chatId)).toEqual(before);
    expect(await listChapters()).toEqual({ revision: before.contents.revision, chapters: [] });

    db.exec("DROP TRIGGER refuse_copy");
    const result = await answer(await inherit());
    const after = memorySnapshot(s, chatId);
    expect(result).toEqual({ revision: after.contents.revision, inherited: true });
    expect(result.revision).not.toBe(before.contents.revision);
    expect(after.records).toEqual({
        pages: [expect.objectContaining({ id: s.p.id })],
        events: [{ ...early, createdRevision: 1 }],
        threads: [{ id: "promise", title: "Return", who: ["gate"], state: "open", openedBy: "early" }],
        runs: [],
    });
    const copied = await listChapters();
    expect(copied).toEqual({ revision: result.revision, chapters: [{ ...original, id: expect.any(String) }] });
    expect(await answer(await inherit())).toEqual({ revision: result.revision, inherited: false });
    expect(memorySnapshot(s, chatId)).toEqual(after);
    expect(await listChapters()).toEqual(copied);
});

it.each(memoryKinds)("writes nothing when the destination already holds only a %s row", async (kind) => {
    const s = await inheritanceServer(true);
    const records = {
        pages: [page("existing")],
        events: [event("existing")],
        threads: [{ id: "existing", title: "Existing", who: [], state: "paused" as const }],
        runs: [run("existing")],
    };
    s.write({ [kind]: records[kind] });
    const before = memorySnapshot(s, chatId);
    expect(await answer(await s.json(`${base}/inherit`, { sourceChatId: "other" }))).toEqual({
        revision: before.contents.revision,
        inherited: false,
    });
    expect(memorySnapshot(s, chatId)).toEqual(before);
});

it("leaves an empty destination unchanged on an epoch refusal or missing source", async () => {
    const s = await inheritanceServer(true);
    const before = memorySnapshot(s, chatId);
    expect(
        await answer(
            await s.request(
                `${base}/inherit`,
                {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify({ sourceChatId: "other" }),
                },
                "old-epoch",
            ),
            412,
        ),
    ).toEqual({ error: "EpochMismatch", epoch: s.epoch });
    expect(memorySnapshot(s, chatId)).toEqual(before);
    expect(await answer(await s.json(`${base}/inherit`, { sourceChatId: "missing" }), 404)).toMatchObject({
        reason: "chatGone",
    });
    expect(memorySnapshot(s, chatId)).toEqual(before);
});

it("refuses edits and inheritance while the real memory task is queued or running and accepts them after cancellation", async () => {
    // Hold the tokenizer worker's message, not a task implementation; fake deadlines cannot race the test.
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const s = await server({ memoryTaskOptions: { now: () => 0 } });
    const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
    function replace<T>(name: string, update: (data: T) => T) {
        const kind = kinds.get(name)!;
        const record = s.store.get(kind, "main")!;
        s.store.put(kind, "main", update(record.data as T), record.revision);
    }
    replace<Record<string, unknown>>("ui", (data) => ({ ...data, memoryAlgorithmType: "structuredMemory" }));
    replace<Record<string, unknown>[]>("modelProfiles", (data) => [
        { ...data[0], modelId: "reverse_proxy", customTokenizer: "claude" },
    ]);
    replace<{ items: { settings: Record<string, unknown> }[] }>("hypaV3Presets", (data) => ({
        ...data,
        items: [{ ...data.items[0], settings: { ...data.items[0].settings, structured: { cadence: "tokens" } } }],
    }));
    const characterKind = kinds.get("characters")!;
    const owner = s.store.get(characterKind, characterId)!;
    s.store.put(characterKind, characterId, { ...(owner.data as object), supaMemory: true }, owner.revision);
    const context = bindChat(s);
    const scope = loadJobScope(s.store, kinds, context);
    const { presetId, modelPresetId, personaId } = context;
    const input: StructuredMemoryTaskInput = {
        kind: "structuredMemory",
        chatRef: { chaId: characterId, chatId },
        epoch: s.epoch,
        admittedRevision: scope.chatRevision,
        sourceGeneration: scope.chatSourceGeneration!,
        speakerId: null,
        binding: { presetId, modelPresetId, personaId },
        effective: { presetId, modelPresetId, fromChain: false },
        maxContext: 10000,
        maxResponse: 100,
        tokenPolicy: memoryTokenPolicy(scope, 3),
        settingsFingerprint: memorySettingsFingerprint(scope),
        confirmedBefore: "next",
    };
    const revision = s.write({ pages: [page("p")] });
    const before = await answer(await s.request(`${base}/records/pages/p`));
    const entered = deferred();
    const release = deferred();
    // The task's first count of its prompt goes to the tokenizer worker: hold that call until the test releases it.
    const post = Worker.prototype.postMessage;
    const spy = vi.spyOn(Worker.prototype, "postMessage").mockImplementation(function (this: Worker, ...args) {
        const [message] = args as [{ family?: string } | undefined];
        if (message?.family === "claude") {
            entered.resolve();
            void release.promise.then(() => post.apply(this, args));
            return;
        }
        return post.apply(this, args);
    });
    const tasks = s.context.memoryTasks!;
    const lease = await tasks.acquireSummaryWriter(input.chatRef, "hold-queue");
    const edit = { kind: "section", pageId: "p", heading: "Facts", body: "Correction after writer" };
    const refused = async () => {
        expect(await answer(await s.json(`${base}/edits`, { revision, edit }), 409)).toMatchObject({
            reason: "fenced",
        });
        expect(await answer(await s.request(`${base}/records/pages/p`))).toEqual(before);
        expect(await answer(await s.json(`${base}/inherit`, { sourceChatId: "other" }), 409)).toMatchObject({
            reason: "fenced",
        });
        expect(await answer(await s.request(`${base}/records/pages/p`))).toEqual(before);
    };
    try {
        tasks.handOff(input);
        expect(tasks.status(input.chatRef)?.state).toBe("queued");
        await refused();
        lease.release();
        await entered.promise;
        expect(tasks.status(input.chatRef)?.state).toBe("running");
        await refused();
    } finally {
        tasks.cancel(input.chatRef);
        lease.release();
        release.resolve();
        await tasks.drain();
        spy.mockRestore();
    }
    expect(await answer(await s.json(`${base}/inherit`, { sourceChatId: "other" }))).toEqual({
        revision,
        inherited: false,
    });
    expect((await answer(await s.json(`${base}/edits`, { revision, edit }))).data.sections[0].body).toBe(
        "Correction after writer",
    );
});

it("refuses edits and inheritance for an admitted job and for its message lock on a different chat", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const entered = deferred<RunningJob>();
    const release = deferred();
    const s = await server({
        generationRunner: async (job) => {
            entered.resolve(job);
            await release.promise;
            job.emit({ type: "done", revision: job.context.chatRevision });
        },
    });
    const context = bindChat(s);
    bindChat(s, "other");
    const revision = s.write({ pages: [page("p")] });
    const otherPath = base.replace(encodeURIComponent(chatId), "other");
    const otherRevision = s.store.memory.write(
        characterId,
        "other",
        {
            epoch: s.epoch,
            baseRevision: s.store.memory.readContents(characterId, "other")!.revision,
        },
        { pages: [page("p")] },
    );
    const edit = { kind: "sectionLock", pageId: "p", heading: "Facts", locked: true };
    await answer(
        await s.json("/api/generations", {
            kind: "command",
            clientId: "tab",
            context,
            command: { type: "button", data: "" },
        }),
    );
    const job = await entered.promise;
    try {
        expect(await answer(await s.json(`${base}/edits`, { revision, edit }), 409)).toMatchObject({
            reason: "fenced",
        });
        expect(await answer(await s.request(`${base}/records/pages/p`))).toEqual({ revision, data: page("p") });
        expect(await answer(await s.json(`${base}/inherit`, { sourceChatId: "other" }), 409)).toMatchObject({
            reason: "fenced",
        });
        // A chat slot alone must not fence a sibling chat.
        await answer(await s.json(`${otherPath}/edits`, { revision: otherRevision, edit: { ...edit, locked: false } }));
        expect(await answer(await s.json(`${otherPath}/inherit`, { sourceChatId: chatId }))).toEqual({
            revision: otherRevision,
            inherited: false,
        });
        job.write(() => ({
            chats: [
                {
                    characterId,
                    chatId: "other",
                    baseRevision: s.store.chatRevision(characterId, "other"),
                    ops: [{ op: "begin", id: "a", generationId: "held" }],
                },
            ],
        }));
        expect(s.context.generationJobs.chatBusy(characterId, "other")).toBe(false);
        expect(await answer(await s.json(`${otherPath}/edits`, { revision: otherRevision, edit }), 409)).toMatchObject({
            reason: "fenced",
        });
        expect(await answer(await s.request(`${otherPath}/records/pages/p`))).toEqual({
            revision: otherRevision,
            data: page("p"),
        });
        expect(await answer(await s.json(`${otherPath}/inherit`, { sourceChatId: chatId }), 409)).toMatchObject({
            reason: "fenced",
        });
    } finally {
        release.resolve();
        await s.context.generationJobs.drain();
    }
    expect(await answer(await s.json(`${base}/inherit`, { sourceChatId: "other" }))).toEqual({
        revision,
        inherited: false,
    });
    for (const [url, token] of [
        [base, revision],
        [otherPath, otherRevision],
    ])
        expect((await answer(await s.json(`${url}/edits`, { revision: token, edit }))).data.sections[0].locked).toBe(
            true,
        );
});

it("restores chat file records on another store with active whole events, an empty Log and no pause", async () => {
    const source = await server();
    const destination = await server();
    bindChat(source);
    const original = source.store.readChatSource(characterId, chatId).data as Chat;
    const sources = original.message.map((m, index) => ({ messageId: m.chatId!, index, hash: messageSourceHash(m) }));
    const p = page("place", "The gate opens. Nothing in this page may be lost.");
    p.sections[0].sources = sources;
    p.sections[0].provenance = ["arrival"];
    const e = { ...event("arrival"), sources, rerecord: true, keptState: "source-kept-state" };
    const threads: MemoryThread[] = [
        { id: "return", title: "Return to the gate", who: [p.id], state: "open", openedBy: e.id },
    ];
    source.write({ pages: [p] });
    source.write({ pages: [p], events: [e], threads, runs: Array.from({ length: 5 }, (_, i) => run(`private-${i}`)) });
    const sourceBefore = memorySnapshot(source, chatId);
    const packed = await answer(await source.request(`${base}/package`));
    const threaded = await answer(
        await source.request(`${base}/threads?revision=${encodeURIComponent(packed.revision)}&cursor=0`),
    );
    const file = JSON.parse(
        JSON.stringify({
            type: "risuChat",
            ver: 2,
            data: original,
            structuredMemory: [{ chatId, pages: packed.pages, events: packed.events, threads: threaded.threads }],
        }),
    );
    // Script the import's new chat id and preserve its message ids on a separate destination store.
    const importedId = "imported-on-another-server";
    await answer(
        await destination.json("/api/resources/batch", {
            chats: [
                {
                    characterId,
                    chatId: importedId,
                    baseRevision: null,
                    ops: [{ op: "create", chat: { ...file.data, id: importedId } }],
                },
            ],
        }),
    );
    const importedBase = `/api/memory/structured/${encodeURIComponent(characterId)}/${importedId}`;
    const restored = await answer(await destination.json(`${importedBase}/restore`, file.structuredMemory[0]));
    expect(restored.restored).toBe(true);
    const restoredPackage = await answer(await destination.request(`${importedBase}/package`));
    const expectedEvent = { ...event("arrival"), sources, keptState: "source-kept-state", createdRevision: 1 };
    expect(restoredPackage).toEqual({ revision: restored.revision, pages: [p], events: [expectedEvent], next: null });
    expect((await answer(await destination.request(`${importedBase}/threads`))).threads).toEqual(threads);
    const imported = destination.store.readChatSource(characterId, importedId).data as Chat;
    expect(imported.message).toEqual(original.message);
    expect(reconcileMemoryEvents(restoredPackage.events, imported.message, messageSourceHash)).toEqual([expectedEvent]);
    const log = await answer(await destination.request(`${importedBase}/runs`));
    expect(log).toEqual({
        revision: restored.revision,
        logGeneration: 0,
        runs: [],
        total: 0,
        next: null,
        summary: {
            totalRuns: 0,
            inputTokens: 0,
            outputTokens: 0,
            durationMs: 0,
            failedRuns: 0,
            deferredRuns: 0,
            detailedRuns: 0,
            byKind: {},
            byStage: {},
        },
    });
    expect(writerPaused(log.runs)).toBe(false);
    expect(memorySnapshot(source, chatId)).toEqual(sourceBefore);
});

it("restores only empty chats, never writes supplied runs, and refuses malformed records atomically", async () => {
    const s = await server();
    const records = {
        pages: [page("p")],
        events: [{ ...event("e"), createdRevision: 99, rerecord: true, keptState: "kept" }],
        threads: [{ id: "t", title: "Return", who: [], state: "open" as const }],
    };
    const empty = memorySnapshot(s, chatId);
    const malformed = {
        ...records,
        pages: [{ ...records.pages[0], sections: [{ ...records.pages[0].sections[0], provenance: [null] }] }],
    };
    await answer(await s.json(`${base}/restore`, malformed), 400);
    expect(memorySnapshot(s, chatId)).toEqual(empty);
    const accepted = await answer(await s.json(`${base}/restore`, { ...records, runs: [run("private")] }));
    expect(accepted.restored).toBe(true);
    expect(memorySnapshot(s, chatId).records).toEqual({
        ...records,
        events: [{ ...event("e"), createdRevision: 1, keptState: "kept" }],
        runs: [],
    });
    for (const existing of [
        { pages: [page("existing")] },
        { events: [event("existing")] },
        { threads: [records.threads[0]] },
        { runs: [run("existing")] },
    ]) {
        const occupied = await server();
        occupied.write(existing);
        const before = memorySnapshot(occupied, chatId);
        expect(await answer(await occupied.json(`${base}/restore`, records))).toEqual({
            revision: before.contents.revision,
            restored: false,
        });
        expect(memorySnapshot(occupied, chatId)).toEqual(before);
    }
});

it("caps restore bodies using the app's memory restore limit without writing a partial record", async () => {
    const s = await server({ routeLimits: { memoryRestoreBodyBytes: 512 } });
    const before = memorySnapshot(s, chatId);
    await answer(
        await s.json(`${base}/restore`, { pages: [page("large", "x".repeat(1024))], events: [], threads: [] }),
        413,
    );
    expect(memorySnapshot(s, chatId)).toEqual(before);
    expect(
        (
            await answer(
                await s.json(`${base}/restore`, {
                    pages: [],
                    events: [],
                    threads: [{ id: "small", title: "Return", who: [], state: "open" }],
                }),
            )
        ).restored,
    ).toBe(true);
});

it("fences restore behind an admitted job and accepts the same records after it ends", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const entered = deferred();
    const release = deferred();
    const s = await server({
        generationRunner: async (job) => {
            entered.resolve();
            await release.promise;
            job.emit({ type: "done", revision: job.context.chatRevision });
        },
    });
    const context = bindChat(s);
    const records = { pages: [page("p")], events: [], threads: [] };
    const before = memorySnapshot(s, chatId);
    await answer(
        await s.json("/api/generations", {
            kind: "command",
            clientId: "tab",
            context,
            command: { type: "button", data: "" },
        }),
    );
    await entered.promise;
    try {
        expect(await answer(await s.json(`${base}/restore`, records), 409)).toMatchObject({ reason: "fenced" });
        expect(memorySnapshot(s, chatId)).toEqual(before);
    } finally {
        release.resolve();
        await s.context.generationJobs.drain();
    }
    expect((await answer(await s.json(`${base}/restore`, records))).restored).toBe(true);
});

it("declines once, stops offering adoption, refuses later adoption and preserves real summaries and projection reads", async () => {
    const s = await server();
    const ui = createKindRegistry(DEFAULT_RESOURCE_KINDS).get("ui")!;
    const current = s.store.get(ui, "main")!;
    s.store.put(ui, "main", { ...(current.data as object), memoryAlgorithmType: "structuredMemory" }, current.revision);
    const summaries = { summaries: [{ text: "Keep this old memory.", chatMemos: ["m0", "m1"], isImportant: false }] };
    storeAdoptionChat(s, summaries);
    const before = memorySnapshot(s, chatId);
    const chatBefore = s.store.readChatSource(characterId, chatId);
    expect((await answer(await s.request(base))).adoption).toEqual({
        adoptable: 1,
        declined: false,
        resettable: false,
    });
    const declined = await answer(await s.request(`${base}/decline`, { method: "POST" }));
    const revision = before.contents.revision.replace(/:0$/, ":1");
    expect(declined).toEqual({ revision, declined: true });
    expect((await answer(await s.request(base))).adoption).toEqual({ adoptable: 0, declined: true, resettable: false });
    const after = memorySnapshot(s, chatId);
    expect(after.records).toEqual(before.records);
    expect(await answer(await s.request(`${base}/decline`, { method: "POST" }))).toEqual({ revision, declined: false });
    expect(await answer(await s.request(`${base}/adopt`, { method: "POST" }))).toEqual({
        revision,
        adopted: 0,
        stale: 0,
    });
    expect(memorySnapshot(s, chatId)).toEqual(after);
    expect(s.store.readChatSource(characterId, chatId)).toEqual(chatBefore);
    expect(
        await answer(await s.json("/api/memory/structured/revisions", { chats: [{ characterId, chatId }] })),
    ).toEqual({ revisions: [null] });
    expect(await answer(await s.request(`${base}/projection`))).toEqual({ revision, hypaV3Data: null });
    const read = await answer(await s.json("/api/resources/read", { chats: [{ characterId, id: chatId }] }));
    expect(read.chats[0].data.hypaV3Data).toEqual(summaries);
});

it("removes only retracted events for good, clears their provenance, and passes the adoption lineage on", async () => {
    const s = await server();
    const retracted = (id: string): MemoryEvent => ({ ...event(id), status: "retracted" });
    const cited = page("p");
    cited.sections[0].provenance = ["gone", "kept"];
    cited.sections[0].unsupported = true;
    s.write({
        pages: [cited, page("untouched")],
        events: [event("kept"), retracted("gone"), { ...retracted("adopted"), writerRun: ADOPTED_WRITER_RUN }],
        runs: [run("r1")],
    });
    s.store.memory.chapters.add(characterId, chatId, s.epoch, chapter(event("kept")));
    const before = memorySnapshot(s, chatId);
    const { revision } = before.contents;

    // A standing event refuses the whole request, a stale revision too, and a malformed list never reaches the store.
    await answer(await s.json(`${base}/events/remove`, { revision, ids: ["gone", "kept"] }), 400);
    await answer(await s.json(`${base}/events/remove`, { revision: "stale", ids: ["gone"] }), 409);
    for (const ids of [[], ["bad\u0000id"], "gone", Array.from({ length: 201 }, (_, index) => `e${index}`)]) {
        await answer(await s.json(`${base}/events/remove`, { revision, ids }), 400);
    }
    expect(memorySnapshot(s, chatId)).toEqual(before);

    const removed = await answer(
        await s.json(`${base}/events/remove`, { revision, ids: ["gone", "adopted", "never-stored"] }),
    );
    expect(removed).toEqual({ revision: revision.replace(/:\d+$/, (n) => `:${Number(n.slice(1)) + 1}`), removed: 2 });
    const after = memorySnapshot(s, chatId);
    expect(after.contents.events.map(({ id }) => id)).toEqual(["kept"]);
    // The only adopted event left, so the event that stays keeps the stored summaries resettable.
    expect(after.records.events).toEqual([{ ...event("kept"), adoptedSummaries: true }]);
    // The section keeps its text and flag and no longer names an event that is gone; nothing else moves.
    expect(after.records.pages).toEqual([
        { ...cited, sections: [{ ...cited.sections[0], provenance: ["kept"] }] },
        page("untouched"),
    ]);
    expect(after.contents.runs).toEqual(before.contents.runs);
    expect(s.store.memory.chapters.list(characterId, chatId)).toMatchObject({ chapters: [chapter(event("kept"))] });

    // A repeat finds none of them and writes nothing, still naming the revision.
    expect(await answer(await s.json(`${base}/events/remove`, { revision: removed.revision, ids: ["gone"] }))).toEqual({
        revision: removed.revision,
        removed: 0,
    });
    expect(memorySnapshot(s, chatId)).toEqual(after);
});

it("declines adoptable summaries when removing the last retracted event would bring the adoption choice back", async () => {
    const s = await server();
    storeAdoptionChat(s, {
        summaries: [{ text: "Keep this old memory.", chatMemos: ["m0", "m1"], isImportant: false }],
    });
    s.write({ events: [{ ...event("adopted"), status: "retracted", writerRun: ADOPTED_WRITER_RUN }] });
    const { revision } = memorySnapshot(s, chatId).contents;
    expect((await answer(await s.request(base))).adoption.adoptable).toBe(0);
    const removed = await answer(await s.json(`${base}/events/remove`, { revision, ids: ["adopted"] }));
    expect(removed.removed).toBe(1);
    const listed = await answer(await s.request(base));
    expect(listed.events).toEqual([]);
    // Without the decline the emptied chat would wait for the choice again and hold every recording.
    expect(listed.adoption).toEqual({ adoptable: 0, declined: true, resettable: false });
});

it("clears every record of a chat with no turn to record and refuses one a start over would record", async () => {
    const s = await server();
    const trashed = { ...page("trashed"), trashedAt: 1 };
    const thread: MemoryThread = { id: "t", title: "A promise", state: "open", who: [], openedBy: "e" };
    s.write({ pages: [page("p"), trashed], events: [event("e")], threads: [thread], runs: [run("r1")] });
    s.store.memory.chapters.add(characterId, chatId, s.epoch, chapter(event("e")));
    const before = memorySnapshot(s, chatId);
    const { revision } = before.contents;
    await answer(await s.json(`${base}/clear`, {}), 400);
    await answer(await s.json(`${base}/clear`, { revision: "stale" }), 409);
    expect(memorySnapshot(s, chatId)).toEqual(before);

    const cleared = await answer(await s.json(`${base}/clear`, { revision }));
    expect(cleared.cleared).toBe(true);
    const after = memorySnapshot(s, chatId);
    expect(after.contents).toMatchObject({ revision: cleared.revision, pages: [], trash: [], events: [], threads: [] });
    // The runs are the Log and stay; the chapters listed events that are gone.
    expect(after.contents.runs).toEqual(before.contents.runs);
    expect(s.store.memory.chapters.list(characterId, chatId)).toMatchObject({ chapters: [] });
    expect(await answer(await s.json(`${base}/clear`, { revision: cleared.revision }))).toEqual({
        revision: cleared.revision,
        cleared: false,
    });

    // With a reply to record, starting over is the rebuild command's: this route would only discard.
    s.write({ events: [event("later")] });
    s.store.applyChanges({
        chats: [
            {
                characterId,
                chatId,
                baseRevision: s.store.chatRevision(characterId, chatId),
                ops: [
                    {
                        op: "replace",
                        chat: {
                            ...chat,
                            message: [
                                { chatId: "m0", role: "user", data: "Question" },
                                { chatId: "m1", role: "char", data: "Answer" },
                            ],
                        },
                    },
                ],
            },
        ],
    });
    const held = memorySnapshot(s, chatId);
    expect(await answer(await s.json(`${base}/clear`, { revision: held.contents.revision }), 409)).toMatchObject({
        reason: "changed",
    });
    expect(memorySnapshot(s, chatId)).toEqual(held);
});

it("clears a saved scene and chapters atomically while preserving the Log", async () => {
    const s = await server();
    const recorded = event("recorded");
    s.write({ pages: [newScenePage("scene")], events: [recorded], runs: [run("log")] });
    s.store.memory.chapters.add(characterId, chatId, s.epoch, chapter(recorded));
    const before = memorySnapshot(s, chatId);
    const clear = () => s.json(`${base}/clear`, { revision: before.contents.revision });
    const db = new DatabaseSync(path.join(s.savePath, "data", "resources.sqlite"));
    cleanups.push(() => db.close());
    db.exec("CREATE TRIGGER refuse_clear BEFORE DELETE ON memory_chapters BEGIN SELECT RAISE(ABORT, 'stop'); END");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    cleanups.push(() => log.mockRestore());

    expect((await clear()).status).toBe(500);
    expect(memorySnapshot(s, chatId)).toEqual(before);
    db.exec("DROP TRIGGER refuse_clear");

    const { revision, cleared } = await answer(await clear());
    const after = memorySnapshot(s, chatId);
    expect(cleared).toBe(true);
    expect(after.contents).toMatchObject({ revision, pages: [], events: [] });
    expect(after.records.runs).toEqual(before.records.runs);
    expect(await answer(await s.request(`${base}/chapters`))).toEqual({ revision, chapters: [] });
});

it("fences chapter removal and clearing from a panel opened before the chat was trashed", async () => {
    const s = await server();
    const entry = event("e");
    s.write({ events: [entry], pages: [page("p")] });
    const savedChapter = chapter(entry);
    s.store.memory.chapters.add(characterId, chatId, s.epoch, savedChapter);
    const before = memorySnapshot(s, chatId);
    const { revision } = await answer(await s.request(base));
    await answer(
        await s.chatTrash("trash", { characterId, chatId, revision: s.store.chatRevision(characterId, chatId) }),
    );

    const remove = await s.json(`${base}/chapters/remove`, { ids: [savedChapter.id] });
    const clear = await s.json(`${base}/clear`, { revision });
    expect([remove.status, clear.status]).toEqual([409, 409]);
    expect(await remove.json()).toMatchObject({ reason: "fenced" });
    expect(await clear.json()).toMatchObject({ reason: "fenced" });
    expect(await answer(await s.request(`${base}/chapters`))).toEqual({ revision, chapters: [savedChapter] });
    expect(memorySnapshot(s, chatId)).toEqual(before);
    await answer(await s.json(`${missingChatBase}/chapters/remove`, { ids: [savedChapter.id] }), 404);
    await answer(await s.json(`${missingChatBase}/clear`, { revision }), 404);
});

it("declines adoptable summaries when clearing, so the emptied chat does not wait for the adoption choice", async () => {
    const s = await server();
    s.store.applyChanges({
        chats: [
            {
                characterId,
                chatId,
                baseRevision: s.store.chatRevision(characterId, chatId),
                ops: [
                    {
                        op: "meta",
                        set: {
                            hypaV3Data: {
                                summaries: [{ text: "Keep this old memory.", chatMemos: [], isImportant: false }],
                            },
                        },
                    },
                ],
            },
        ],
    });
    s.write({ events: [{ ...event("adopted"), writerRun: ADOPTED_WRITER_RUN }] });
    const { revision } = memorySnapshot(s, chatId).contents;
    expect((await answer(await s.json(`${base}/clear`, { revision }))).cleared).toBe(true);
    expect((await answer(await s.request(base))).adoption).toEqual({
        adoptable: 0,
        declined: true,
        resettable: false,
    });
});

it("carries a decline through copies and branches even without crossing records, once only", async () => {
    for (const mode of ["copy", "branch", "no source records", "no supported records"] as const) {
        const s = mode === "no source records" ? await server() : await inheritanceServer(mode !== "copy");
        writeMemory(s.store, characterId, "other", { adoptionDeclined: true });
        if (mode === "no supported records")
            writeMemory(s.store, characterId, "other", { remove: { pages: ["gate"], threads: ["promise"] } });
        storeAdoptionChat(s, { summaries: [{ text: "Old memory", chatMemos: [], isImportant: false }] });
        if (mode === "copy" || mode === "branch") {
            const source = s.store.readChatSource(characterId, "other").data as Chat;
            s.store.applyChanges({
                chats: [
                    {
                        characterId,
                        chatId,
                        baseRevision: s.store.chatRevision(characterId, chatId),
                        ops: [
                            {
                                op: "replace",
                                chat: {
                                    ...source,
                                    id: chatId,
                                    message: mode === "copy" ? source.message : source.message.slice(0, 1),
                                },
                            },
                        ],
                    },
                ],
            });
        }
        const before = memorySnapshot(s, "other");
        const start = s.store.memory.readContents(characterId, chatId)!.revision;
        const result = await answer(await s.json(`${base}/inherit`, { sourceChatId: "other" }));
        expect(result).toEqual({
            revision: start.replace(/:0$/, ":1"),
            inherited: mode === "copy" || mode === "branch",
        });
        expect((await answer(await s.request(base))).adoption).toMatchObject({ adoptable: 0, declined: true });
        const inherited = memorySnapshot(s, chatId);
        expect(inherited.contents.events.map(({ id }) => id)).toEqual(
            mode === "copy" ? ["early", "late"] : mode === "branch" ? ["early"] : [],
        );
        expect(await answer(await s.json(`${base}/inherit`, { sourceChatId: "other" }))).toEqual({
            revision: result.revision,
            inherited: false,
        });
        expect(memorySnapshot(s, chatId)).toEqual(inherited);
        expect(memorySnapshot(s, "other")).toEqual(before);
    }
});

it("leaves decline out of chat files while restoring records leaves an existing decline in place", async () => {
    const source = await server();
    storeAdoptionChat(source, { summaries: [{ text: "Old memory", chatMemos: ["m0"], isImportant: false }] });
    await answer(await source.request(`${base}/decline`, { method: "POST" }));
    const packed = await answer(await source.request(`${base}/package`));
    const threaded = await answer(await source.request(`${base}/threads`));
    const file = JSON.parse(
        JSON.stringify({
            type: "risuChat",
            ver: 2,
            data: source.store.readChatSource(characterId, chatId).data,
            structuredMemory: { pages: packed.pages, events: packed.events, threads: threaded.threads },
        }),
    );
    expect(file.data).not.toHaveProperty("adoptionDeclined");
    expect(file.structuredMemory).toEqual({ pages: [], events: [], threads: [] });
    const imported = await server();
    storeAdoptionChat(imported, file.data.hypaV3Data);
    await answer(await imported.json(`${base}/restore`, file.structuredMemory));
    expect((await answer(await imported.request(base))).adoption).toEqual({
        adoptable: 1,
        declined: false,
        resettable: false,
    });
    const restored = await answer(
        await source.json(`${base}/restore`, { pages: [page("imported")], events: [], threads: [] }),
    );
    expect(restored.restored).toBe(true);
    expect(source.store.memory.readContents(characterId, chatId)?.adoptionDeclined).toBe(true);
    expect((await answer(await source.request(base))).adoption).toMatchObject({ adoptable: 0, declined: true });
});

it("resets only adopted real summaries, publishes the chat revision and refuses a later summary the projection owns", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    const s = await server();
    const ui = createKindRegistry(DEFAULT_RESOURCE_KINDS).get("ui")!;
    const current = s.store.get(ui, "main")!;
    s.store.put(ui, "main", { ...(current.data as object), memoryAlgorithmType: "structuredMemory" }, current.revision);
    const node = serve({ fetch: s.app.fetch, port: 0, hostname: "127.0.0.1" }) as http.Server;
    await new Promise<void>((resolve) => node.once("listening", resolve));
    allowListenerOrigin(node);
    s.context.attachWebSocket(node);
    const ws = new WebSocket(
        `ws://127.0.0.1:${(node.address() as { port: number }).port}/api/events/ws?risu-auth=${await s.signer.jwt()}`,
    );
    const frames: EventFeedFrame[] = [];
    ws.on("message", (data) => frames.push(JSON.parse(String(data))));
    cleanups.push(async () => {
        ws.terminate();
        node.closeAllConnections();
        await new Promise<void>((resolve) => node.close(() => resolve()));
    });
    await new Promise<void>((resolve) => ws.once("message", () => resolve()));
    const summaries = { summaries: [{ text: "Adopted memory.", chatMemos: ["m0", "m1"], isImportant: false }] };
    storeAdoptionChat(s, summaries);
    const refuse = async () => {
        const before = s.store.readChatSource(characterId, chatId);
        const memory = memorySnapshot(s, chatId);
        expect((await answer(await s.request(base))).adoption.resettable).toBe(false);
        expect(await answer(await s.request(`${base}/reset-summaries`, { method: "POST" }))).toEqual({
            chatRevision: before.revision,
            reset: false,
        });
        expect(s.store.readChatSource(characterId, chatId)).toEqual(before);
        expect(memorySnapshot(s, chatId)).toEqual(memory);
    };
    await refuse();
    s.write({ events: [event("ordinary")] });
    await refuse();
    s.write({ remove: { events: ["ordinary"] } });
    await answer(await s.request(`${base}/adopt`, { method: "POST" }));
    expect((await answer(await s.request(base))).adoption.resettable).toBe(true);
    const memory = memorySnapshot(s, chatId);
    const beforeRevision = s.store.chatRevision(characterId, chatId)!;
    const result = await answer(await s.request(`${base}/reset-summaries`, { method: "POST" }));
    expect(result.reset).toBe(true);
    expect(result.chatRevision).not.toBe(beforeRevision);
    expect(s.store.readChatSource(characterId, chatId).data).not.toHaveProperty("hypaV3Data");
    expect(memorySnapshot(s, chatId)).toEqual(memory);
    await new Promise<void>((resolve) => {
        ws.once("pong", () => resolve());
        ws.ping();
    });
    expect(frames.filter((frame) => frame.type === "change")).toEqual([
        expect.objectContaining({
            changes: expect.objectContaining({
                chats: [expect.objectContaining({ characterId, id: chatId, revision: result.chatRevision })],
            }),
        }),
    ]);
    const read = await answer(await s.json("/api/resources/read", { chats: [{ characterId, id: chatId }] }));
    expect(isSealedHypaV3Data(read.chats[0].data.hypaV3Data)).toBe(true);
    expect(read.chats[0].data.hypaV3Data.summaries.map((summary: { text: string }) => summary.text)).toEqual([
        "Adopted memory.",
    ]);
    await refuse();
    // After the reset the projection answers for the chat, so a real value a write brings (a tab from
    // before the switch, a replay) is dropped with the rest of the write kept, and no hold follows.
    const newer = { summaries: [{ text: "New summary after reset", chatMemos: ["m1"], isImportant: true }] };
    storeAdoptionChat(s, newer);
    expect(isSealedHypaV3Data((await answer(await s.request(`${base}/projection`))).hypaV3Data)).toBe(true);
    expect(s.store.readChatSource(characterId, chatId).data).not.toHaveProperty("hypaV3Data");
    expect(s.store.readChatSource(characterId, chatId).data?.message.map(({ chatId }) => chatId)).toEqual(["m0", "m1"]);
    s.write({ adoptionDeclined: true });
    await refuse();
});

it.each([
    ["edits", { edit: { kind: "section", pageId: "p", heading: "Facts", body: "Changed" } }],
    ["revert", { pageId: "p", historyId: "writer-change" }],
    ["inherit", { sourceChatId: "other" }],
    ["restore", { pages: [page("restored")], events: [], threads: [] }],
    ["page-tools", { tool: { kind: "trash", pageId: "p" } }],
    ["import", { files: [importPageFile] }],
    ["adopt", {}],
    ["decline", {}],
    ["reset-summaries", {}],
    ["events/remove", { ids: ["e"] }],
    ["clear", {}],
    ["rebuild/abandon", { runId: "run" }],
])("refuses %s during restore maintenance while keeping reads available", async (route, body) => {
    const s = await server();
    s.write({ pages: [page("p")], events: [event("e")] });
    const before = memorySnapshot(s, chatId);
    const chatBefore = s.store.readChatSource(characterId, chatId);
    const ui = await answer(await s.get("ui", "main"));
    await s.context.snapshots.withMaintenance(async () => {
        const resource = await s.put("ui", "main", { baseRevision: ui.revision, data: ui.data });
        expect(resource.status).toBe(503);
        const response = await s.json(`${base}/${route}`, { revision: before.contents.revision, ...body });
        expect(response.status).toBe(503);
        expect(response.headers.get("retry-after")).toBe(resource.headers.get("retry-after"));
        expect(response.headers.get("retry-after")).toBe("5");
        expect(await response.json()).toEqual(await resource.json());
        expect((await answer(await s.request(`${base}/records/pages/p`))).data).toEqual(page("p"));
        expect((await answer(await s.request(base))).revision).toBe(before.contents.revision);
        expect(memorySnapshot(s, chatId)).toEqual(before);
        expect(s.store.readChatSource(characterId, chatId)).toEqual(chatBefore);
    });
});

it("refuses an edit whose body finishes after restore maintenance begins", async () => {
    const s = await server();
    s.write({ pages: [page("p")] });
    const before = memorySnapshot(s, chatId);
    const entered = deferred();
    const release = deferred();
    const response = s.app.request(`${base}/edits`, {
        method: "POST",
        headers: await s.headers({ "content-type": "application/json" }),
        body: new ReadableStream<Uint8Array>(
            {
                async pull(controller) {
                    entered.resolve();
                    await release.promise;
                    controller.enqueue(
                        Buffer.from(
                            JSON.stringify({
                                revision: before.contents.revision,
                                edit: { kind: "section", pageId: "p", heading: "Facts", body: "Changed" },
                            }),
                        ),
                    );
                    controller.close();
                },
            },
            { highWaterMark: 0 },
        ),
        duplex: "half",
    } as RequestInit);
    await entered.promise;
    await s.context.snapshots.withMaintenance(async () => {
        release.resolve();
        expect(await answer(await response, 503)).toEqual({ error: "Maintenance in progress" });
        expect(memorySnapshot(s, chatId)).toEqual(before);
    });
    const edited = await answer(
        await s.json(`${base}/edits`, {
            revision: before.contents.revision,
            edit: { kind: "section", pageId: "p", heading: "Facts", body: "Changed" },
        }),
    );
    expect(edited.data.sections[0].body).toBe("Changed");
});
