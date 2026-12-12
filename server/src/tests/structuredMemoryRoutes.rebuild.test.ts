// @vitest-environment node
import path from "node:path";
import { LLMFormat } from "../../../shared/llm.ts";
import { DatabaseSync, StatementSync } from "node:sqlite";
import { ADOPTED_WRITER_RUN } from "../../../shared/structuredMemory.ts";
import { defaultPrompts, analysisSlots, patchSlots } from "../prompt/memory/structured/prompts.ts";
import { expect, it, vi } from "vitest";
import type { RunningJob } from "../jobs/generationJobs.ts";
import type { Chat, Message } from "../../../shared/database.ts";
import type { ChatOp } from "../../../shared/chats.ts";
import { createKindRegistry, DEFAULT_RESOURCE_KINDS } from "../data/kinds.ts";
import { messageSourceHash } from "../data/memoryStore.ts";
import { readRecordSet, rebuildChanges, rebuildSeed } from "../prompt/memory/structured/rebuild.ts";
import {
    cleanups,
    characterId,
    chatId,
    base,
    missingChatBase,
    bytes,
    page,
    event,
    chapter,
    answer,
    server,
    memorySnapshot,
    storeAdoptionChat,
    run,
    observeMemoryRows,
    bindChat,
    stageRun,
    setupStructuredMemoryRoutes,
} from "./structuredMemoryRoutesHarness.ts";

setupStructuredMemoryRoutes();

it("includes fresh mode in the cost error for an invalid turn count", async () => {
    const s = await server();
    const query = new URLSearchParams({ mode: "rebuild", turns: "3" });
    const response = await s.request(`${base}/cost?${query}`);
    const { error } = await answer(response, 400);

    expect(error).toMatch(/\brebuild\b/);
    expect(error).toMatch(/\bfresh\b/);
    expect(error).toMatch(/turns.*1 or 2/);
});

it("reports durable rebuild progress alongside live threads", async () => {
    const s = await server();
    const thread = { id: "live", title: "The missing key", who: [], state: "open" as const };
    s.write({ threads: [thread] });
    stageRun(s);

    expect(await answer(await s.request(`${base}/threads`))).toMatchObject({
        threads: [thread],
        rebuild: { mode: "rebuild", done: 1, total: 1, resumable: true },
    });
});

it("rejects a bodyless abandon request and keeps the current rebuild staged", async () => {
    const s = await server();
    stageRun(s);
    const path = `${base}/rebuild/abandon`;

    expect((await s.request(path, { method: "POST" })).status).toBe(400);
    expect(s.store.memory.rebuild.status(characterId, chatId)).toMatchObject({ done: 1 });
    expect(s.store.memory.rebuild.staged.readRecord(characterId, chatId, "pages", "staged")?.data).toEqual(
        page("staged"),
    );
});

it("rejects a stale abandon with 409 and leaves the replacement task and staging intact", async ({
    onTestFinished,
}) => {
    const s = await server();
    const { rebuild } = s.store.memory;
    const ref = [characterId, chatId] as const;
    const path = `${base}/rebuild/abandon`;
    const revision = s.write({ pages: [page("live")] });
    stageRun(s);
    const oldRunId = rebuild.status(...ref)?.runId ?? "legacy-run";
    rebuild.swap(...ref, { epoch: s.epoch, baseRevision: revision }, {});
    stageRun(s);
    const replacement = rebuild.status(...ref)!;
    const staged = rebuild.staged.readContents(...ref);
    const cancel = vi.spyOn(s.context.memoryTasks!, "cancel");
    onTestFinished(() => cancel.mockRestore());

    expect(await answer(await s.json(path, { runId: oldRunId }), 409)).toMatchObject({ reason: "changed" });
    expect(replacement.runId).not.toBe(oldRunId);
    expect(cancel).not.toHaveBeenCalled();
    expect(rebuild.status(...ref)).toEqual(replacement);
    expect(rebuild.staged.readContents(...ref)).toEqual(staged);

    expect(await answer(await s.json(path, { runId: replacement.runId }))).toMatchObject({ abandoned: true });
    expect(cancel).toHaveBeenCalledExactlyOnceWith({ chaId: characterId, chatId });
    expect(rebuild.staged.readContents(...ref)).toBeNull();
    expect(s.store.memory.readRecord(...ref, "pages", "live")?.data).toEqual(page("live"));
    expect(await answer(await s.json(path, { runId: replacement.runId }))).toMatchObject({ abandoned: false });
    expect(cancel).toHaveBeenCalledTimes(1);
});

it("admits both chapter command shapes and rejects malformed commands before dispatch", async () => {
    const admitted: RunningJob["command"][] = [];
    const s = await server({
        generationRunner: async (job) => {
            admitted.push(job.command);
            job.emit({ type: "done", revision: job.context.chatRevision });
        },
    });
    const context = bindChat(s);
    const post = (fields: Record<string, unknown>) =>
        s.json("/api/generations", {
            kind: "command",
            clientId: "tab",
            context,
            command: { type: "memoryChapters", ...fields },
        });

    for (const fields of [
        { limit: 0 },
        { limit: 21 },
        { limit: 1.5 },
        { limit: 1, remake: "old" },
        { remake: "" },
        { remake: ".." },
    ]) {
        expect((await post(fields)).status, JSON.stringify(fields)).toBe(400);
    }
    const accepted = [{ limit: 1 }, { limit: 20 }, { remake: "chapter-문" }];
    for (const fields of accepted) {
        expect((await post(fields)).status, JSON.stringify(fields)).toBe(200);
        await s.context.generationJobs.drain();
    }
    expect(admitted).toEqual(accepted.map((fields) => ({ type: "memoryChapters", ...fields })));
});

it("counts eligible chapter units without writing or cleaning up orphans", async () => {
    const s = await server();
    bindChat(s);
    const events = Array.from({ length: 30 }, (_, i) => ({
        ...event(`e${i}`),
        sources: [{ messageId: "u", index: 0, hash: messageSourceHash({ role: "user", data: "A gate." }) }],
    }));
    const gone = event("gone");
    const orphan = chapter(gone);
    s.write({ events: [...events, gone] });
    s.store.memory.chapters.add(characterId, chatId, s.epoch, orphan);
    const revision = s.write({ events: [{ ...gone, status: "retracted" }] });
    const reader = new DatabaseSync(path.join(s.savePath, "data", "resources.sqlite"), { readOnly: true });
    cleanups.push(() => reader.close());
    const version = reader.prepare("PRAGMA data_version");
    const cost = async () => {
        const before = version.get();
        const result = await answer(await s.request(`${base}/chapters/cost`));
        expect(version.get()).toEqual(before);
        return result;
    };
    const model = vi.spyOn(s.context.llmRequests, "runInJob");
    try {
        expect(await cost()).toEqual({ units: 2 });
        const existing = chapter(events[0]);
        s.store.memory.chapters.add(characterId, chatId, s.epoch, existing);
        expect(await cost()).toEqual({ units: 1 });
        expect(s.store.memory.chapters.list(characterId, chatId)).toEqual({ revision, chapters: [orphan, existing] });
        expect(model).not.toHaveBeenCalled();
    } finally {
        model.mockRestore();
    }
});

it("excludes a unit claimed by a malformed chapter from the chapter cost", async () => {
    const s = await server();
    bindChat(s);
    const events = Array.from({ length: 20 }, (_, i) => ({
        ...event(`e${i}`),
        sources: [{ messageId: "u", index: 0, hash: messageSourceHash({ role: "user", data: "A gate." }) }],
    }));
    s.write({ events });
    const existing = chapter(events[0]);
    s.store.memory.chapters.add(characterId, chatId, s.epoch, existing);
    const data = JSON.stringify({ ...existing, synopsis: null }, null, 2);
    const db = new DatabaseSync(path.join(s.savePath, "data", "resources.sqlite"));
    cleanups.push(() => db.close());
    db.prepare("UPDATE memory_chapters SET data = ? WHERE id = ?").run(data, existing.id);

    expect(await answer(await s.request(`${base}/chapters/cost`))).toEqual({ units: 0 });
    expect(db.prepare("SELECT data FROM memory_chapters WHERE id = ?").get(existing.id)).toEqual({ data });
});

it("lists chapters with the memory revision and refuses an oversized list before reading any chapter body", async () => {
    const events = [event("first"), event("second")];
    const [first, second] = events.map((e) => chapter(e));
    const s = await server({ routeLimits: { memoryPackageRoundBytes: bytes(first) + bytes(second) - 1 } });
    const revision = s.write({ events });
    const chapters = s.store.memory.chapters;
    chapters.add(characterId, chatId, s.epoch, first);
    expect(await answer(await s.request(`${base}/chapters`))).toEqual({ revision, chapters: [first] });
    expect(
        await answer(await s.request(`${base.replace(encodeURIComponent(chatId), "gone")}/chapters`), 404),
    ).toMatchObject({
        reason: "chatGone",
    });
    chapters.add(characterId, chatId, s.epoch, second);
    const observed = observeMemoryRows(["chapters"]);
    try {
        expect(await answer(await s.request(`${base}/chapters`), 413)).toMatchObject({ reason: "tooLarge" });
        expect(observed.bodies.chapters).toBe(0);
    } finally {
        observed.restore();
    }
});

it("removes only the requested chapters with a current epoch and an open write fence", async () => {
    const s = await server();
    const events = [event("first"), event("kept"), event("last")];
    const revision = s.write({ events });
    const chapters = events.map((e) => chapter(e));
    for (const row of chapters) s.store.memory.chapters.add(characterId, chatId, s.epoch, row);
    const remove = { ids: [chapters[0].id, chapters[2].id] };
    const route = `${base}/chapters/remove`;
    expect(await answer(await s.json(route, remove, {}, "old-epoch"), 412)).toMatchObject({ error: "EpochMismatch" });
    stageRun(s);
    expect(await answer(await s.json(route, remove), 409)).toMatchObject({ reason: "fenced" });
    expect(await answer(await s.request(`${base}/chapters`))).toEqual({ revision, chapters });
    s.store.memory.rebuild.abandon(characterId, chatId, s.epoch);
    expect(await answer(await s.json(route, remove))).toEqual({ removed: 2 });
    expect(await answer(await s.request(`${base}/chapters`))).toEqual({ revision, chapters: [chapters[1]] });
});

it("fences abandoning a paused rebuild while its chat is trashed and allows resuming after restore", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const s = await server({ memoryTaskOptions: { now: () => 1 } });
    const context = bindChat(s);
    s.store.applyChanges({
        chats: [
            {
                characterId,
                chatId,
                baseRevision: context.chatRevision,
                ops: [{ op: "meta", set: { memoryMode: "structuredMemory", memoryEnabled: true } }],
            },
        ],
    });
    stageRun(s);
    const paused = { mode: "rebuild", done: 1, total: 1, resumable: true };
    expect((await answer(await s.request(base))).rebuild).toMatchObject(paused);

    const trashed = await answer(
        await s.chatTrash("trash", { characterId, chatId, revision: s.store.chatRevision(characterId, chatId) }),
    );
    expect(
        await answer(
            await s.json(`${base}/rebuild/abandon`, {
                runId: s.store.memory.rebuild.status(characterId, chatId)!.runId,
            }),
            409,
        ),
    ).toMatchObject({
        reason: "fenced",
    });
    await answer(await s.json(`${missingChatBase}/rebuild/abandon`, { runId: "missing" }), 404);
    const restored = await answer(await s.chatTrash("restore", { characterId, chatId, revision: trashed.revision }));
    expect((await answer(await s.request(base))).rebuild).toMatchObject(paused);

    const tasks = s.context.memoryTasks!;
    const ref = { chaId: characterId, chatId };
    // Keep the resumed task queued so the test observes admission without calling a model.
    const lease = await tasks.acquireSummaryWriter(ref, "test");
    try {
        const accepted = await answer(
            await s.json("/api/generations", {
                kind: "command",
                clientId: "tab",
                context: { ...context, chatRevision: restored.revision },
                command: { type: "memoryRebuild", resume: true },
            }),
        );
        await s.context.generationJobs.drain();
        expect(s.context.generationJobs.status(accepted.jobId, "tab")?.terminal).toMatchObject({ type: "done" });
        expect(tasks.status(ref)).toMatchObject({ kind: "structuredMemory", state: "queued" });
    } finally {
        tasks.cancel(ref);
        lease.release();
    }
});

it("previews folds by stored status only for backfill with user omission enabled", async () => {
    const s = await server();
    bindChat(s);
    // The reply has changed since anchoring: the preview is an upper bound, not a reconciliation.
    s.write({
        events: [
            {
                ...event("adopted"),
                writerRun: ADOPTED_WRITER_RUN,
                sources: [{ messageId: "a", index: 1, hash: "old-reply-hash" }],
            },
        ],
    });
    const kind = createKindRegistry(DEFAULT_RESOURCE_KINDS).get("hypaV3Presets")!;
    for (const omitUserMessages of [true, false]) {
        const record = s.store.get(kind, "main")!;
        const data = record.data as { selectedId: string; items: { id: string; settings: Record<string, unknown> }[] };
        s.store.put(
            kind,
            "main",
            {
                ...data,
                items: data.items.map((item) => ({
                    ...item,
                    settings: { ...item.settings, structured: { omitUserMessages } },
                })),
            },
            record.revision,
        );
        for (const mode of ["backfill", "rebuild", "fresh", "record"] as const) {
            const cost = await answer(
                await s.request(`${base}/cost?mode=${mode}&turns=1${mode === "record" ? "&through=a" : ""}`),
            );
            if (mode === "backfill" && omitUserMessages) {
                expect(cost).toEqual({ calls: 0, messages: 0, estimatedTokens: 0, folds: 1 });
            } else {
                expect(cost).not.toHaveProperty("folds");
            }
        }
    }
});

it("previews rebuild, backfill and record costs from stored messages without writing, even during a run", async () => {
    const s = await server();
    bindChat(s);
    const messages: Message[] = ["u1", "a1", "u2", "a2", "u3", "a3", "u4"].map((id) => ({
        chatId: id,
        role: id.startsWith("u") ? "user" : "char",
        data: "한",
    }));
    s.store.applyChanges({
        chats: [
            {
                characterId,
                chatId,
                baseRevision: s.store.chatRevision(characterId, chatId),
                ops: [
                    {
                        op: "replace",
                        chat: { ...(s.store.readChatSource(characterId, chatId).data as Chat), message: messages },
                    },
                ],
            },
        ],
    });
    s.write({
        events: [
            {
                ...event("adopted"),
                writerRun: ADOPTED_WRITER_RUN,
                sources: [{ messageId: "a1", index: 1, hash: messageSourceHash(messages[1]) }],
            },
        ],
    });
    stageRun(s);
    const before = memorySnapshot(s, chatId);
    const chatBefore = s.store.readChatSource(characterId, chatId);
    const writes = s.store.writeCount();
    for (const [query, expected] of [
        ["mode=rebuild&turns=2", { calls: 2, messages: 6 }],
        ["mode=backfill&turns=1", { calls: 3, messages: 5 }],
        ["mode=record&turns=1&through=a3", { calls: 2, messages: 4 }],
    ] as const) {
        const cost = await answer(await s.request(`${base}/cost?${query}`));
        expect(cost).toMatchObject(expected);
        expect(Number.isSafeInteger(cost.estimatedTokens)).toBe(true);
        expect(cost.estimatedTokens).toBeGreaterThan(0);
    }
    expect(memorySnapshot(s, chatId)).toEqual(before);
    expect(s.store.readChatSource(characterId, chatId)).toEqual(chatBefore);
    expect(s.store.writeCount()).toBe(writes);
});

it("fences generation and memory mutations during a stopped run while allowing previews, checkpoint saves and live-only exports and copies", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const admitted: string[] = [];
    const s = await server({
        generationRunner: async (job) => {
            admitted.push(job.kind);
            job.emit({ type: "done", revision: job.context.chatRevision });
        },
    });
    const context = bindChat(s);
    const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
    const ui = kinds.get("ui")!;
    s.store.put(
        ui,
        "main",
        { ...(s.store.get(ui, "main")!.data as object), memoryAlgorithmType: "structuredMemory" },
        s.store.get(ui, "main")!.revision,
    );
    s.write({ pages: [page("live")], events: [event("live")] });
    stageRun(s);
    s.store.memory.rebuild.noteStop(characterId, chatId, { epoch: s.epoch, reason: "cancelled" });
    const before = memorySnapshot(s, chatId);
    for (const action of [
        { kind: "send" },
        { kind: "continue" },
        { kind: "command", command: { type: "manual", name: "trigger" } },
        { kind: "command", command: { type: "button", data: "button" } },
        { kind: "command", command: { type: "memoryRecord", messageId: "a" } },
    ]) {
        const response = await s.json("/api/generations", { ...action, context, clientId: "tab" });
        expect(response.status, await response.text()).toBe(409);
    }
    expect(admitted).toEqual([]);
    await answer(await s.json("/api/generations", { kind: "preview", context, clientId: "tab" }));
    await s.context.generationJobs.drain();
    expect(admitted).toEqual(["preview"]);
    const mutations = [
        [
            "edits",
            { revision: before.contents.revision, edit: { kind: "page", pageId: "live", contextMode: "always" } },
        ],
        ["adopt", {}],
        ["decline", {}],
        ["reset-summaries", {}],
        ["events/remove", { revision: before.contents.revision, ids: ["live"] }],
        ["clear", { revision: before.contents.revision }],
        ["restore", { pages: [], events: [], threads: [] }],
        ["inherit", { sourceChatId: "other" }],
    ] as const;
    for (const [route, body] of mutations)
        expect(await answer(await s.json(`${base}/${route}`, body), 409)).toMatchObject({ reason: "fenced" });
    const saved = await answer(
        await s.json("/api/chat-checkpoints/save", { characterId, chatId, name: "During rebuild" }),
    );
    await answer(
        await s.json("/api/chat-checkpoints/load", {
            characterId,
            chatId,
            id: saved.checkpoint.id,
            chatBaseRevision: context.chatRevision,
        }),
        409,
    );
    const checkpoint = s.store.checkpoints.readMemory(characterId, chatId, saved.checkpoint.id)!;
    expect(checkpoint.captured).toBe(true);
    if (!checkpoint.captured) throw new Error("Checkpoint missed live memory");
    expect(checkpoint.texts.pages.map((text) => JSON.parse(text))).toEqual([page("live")]);
    expect(checkpoint.texts.events.map((text) => JSON.parse(text).id)).toEqual(["live"]);
    expect(checkpoint.texts.threads).toEqual([]);
    expect(await answer(await s.request(`${base}/package`))).toMatchObject({
        pages: [page("live")],
        events: [expect.objectContaining({ id: "live" })],
        next: null,
    });
    expect(await answer(await s.request(`${base}/threads`))).toMatchObject({ threads: [] });
    const other = `/api/memory/structured/${encodeURIComponent(characterId)}/other`;
    expect(await answer(await s.json(`${other}/inherit`, { sourceChatId: chatId }))).toMatchObject({ inherited: true });
    expect(memorySnapshot(s, "other").records.pages).toEqual([page("live")]);
    expect(s.store.memory.rebuild.status(characterId, "other")).toBeNull();
    expect(memorySnapshot(s, chatId)).toEqual(before);
    s.store.put(
        ui,
        "main",
        { ...(s.store.get(ui, "main")!.data as object), memoryAlgorithmType: "hypaV3" },
        s.store.get(ui, "main")!.revision,
    );
    await answer(await s.json("/api/generations", { kind: "send", context, clientId: "tab" }));
    await s.context.generationJobs.drain();
    expect(admitted).toEqual(["preview", "send"]);
    expect(
        await answer(
            await s.json(`${base}/rebuild/abandon`, {
                runId: s.store.memory.rebuild.status(characterId, chatId)!.runId,
            }),
        ),
    ).toMatchObject({
        abandoned: true,
    });
    expect(memorySnapshot(s, chatId)).toEqual(before);
});

it("reconciles message edits and confirmed deletions into both live and staged events during a rebuild", async () => {
    const s = await server();
    bindChat(s);
    const stored = s.store.readChatSource(characterId, chatId).data as Chat;
    const sources = stored.message
        .slice(0, 2)
        .map((message, index) => ({ messageId: message.chatId!, index, hash: messageSourceHash(message) }));
    s.write({ events: [{ ...event("live"), sources }] });
    stageRun(s);
    const staged = s.store.memory.rebuild.staged;
    staged.write(
        characterId,
        chatId,
        { epoch: s.epoch, baseRevision: staged.readContents(characterId, chatId)!.revision },
        { events: [{ ...event("staged"), sources }] },
    );
    const edit = (ops: ChatOp[]) =>
        s.json("/api/resources/batch", {
            chats: [{ characterId, chatId, baseRevision: s.store.chatRevision(characterId, chatId), ops }],
        });
    await answer(await edit([{ op: "patchMessage", id: "a", set: { data: "The gate shuts." } }]));
    expect(s.store.memory.readRecord(characterId, chatId, "events", "live")?.data).toMatchObject({ rerecord: true });
    expect(staged.readRecord(characterId, chatId, "events", "staged")?.data).toMatchObject({ rerecord: true });
    await answer(await edit([{ op: "remove", ids: ["a"], retract: true }]));
    expect(s.store.memory.readRecord(characterId, chatId, "events", "live")?.data.status).toBe("retracted");
    expect(staged.readRecord(characterId, chatId, "events", "staged")?.data.status).toBe("retracted");
});

it("keeps adopted summaries and their reset offer through repeated swaps, replacing only fully reproduced events", async () => {
    const s = await server();
    storeAdoptionChat(s, {
        summaries: [{ text: "Reproducible summary", chatMemos: ["m0", "m1"], isImportant: false }],
    });
    await answer(await s.request(`${base}/adopt`, { method: "POST" }));
    s.write({ events: [event("carried")] });
    const chatBefore = s.store.readChatSource(characterId, chatId);
    const initial = readRecordSet(s.store.memory, characterId, chatId)!;
    const reproduced = initial.events.find(({ sources }) => sources.length === 2)!;
    const carried = initial.events.find(({ sources }) => sources.length === 0)!;
    for (let i = 0; i < 2; i++) {
        const live = readRecordSet(s.store.memory, characterId, chatId)!;
        const rebuild = s.store.memory.rebuild;
        rebuild.begin(
            characterId,
            chatId,
            { epoch: s.epoch, mode: "rebuild", plan: [["m0", "m1"]] },
            rebuildSeed("rebuild", live),
        );
        rebuild.staged.write(
            characterId,
            chatId,
            { epoch: s.epoch, baseRevision: rebuild.staged.readContents(characterId, chatId)!.revision, advance: true },
            {
                events: [{ ...event(`new-${i}`), sources: reproduced.sources }],
                runs: [{ ...run(`new-${i}`), result: "recorded", language: i === 0 ? "English" : "Korean" }],
            },
        );
        const staged = readRecordSet(rebuild.staged, characterId, chatId)!;
        rebuild.swap(
            characterId,
            chatId,
            { epoch: s.epoch, baseRevision: live.contents.revision },
            rebuildChanges("rebuild", live, staged)!,
        );
        expect(s.store.memory.readRecord(characterId, chatId, "events", carried.id)?.data).toEqual(carried);
        expect(s.store.memory.readContents(characterId, chatId)!.events.map(({ id }) => id)).toEqual([
            carried.id,
            `new-${i}`,
        ]);
        expect(s.store.memory.readRecord(characterId, chatId, "events", `new-${i}`)?.data.createdRevision).toBe(
            Number(live.contents.revision.split(":").at(-1)) + 1,
        );
        expect(s.store.readChatSource(characterId, chatId)).toEqual(chatBefore);
        // The latest failure does not replace the language of the latest recorded run.
        s.write({ runs: [{ ...run(`failed-${i}`), result: "failed", language: "French" }] });
        expect(await answer(await s.request(base))).toMatchObject({
            adoption: { resettable: true },
            recordedLanguage: i === 0 ? "English" : "Korean",
        });
    }
});

it.each(["memoryRecord", "memoryRebuild"] as const)(
    "admits %s by the chat's mode and refuses HypaV3-mode chats under global Structured Memory",
    async (type) => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        for (const mode of ["structuredMemory", "hypaV3"] as const) {
            const s = await server({ memoryTaskOptions: { now: () => 1 } });
            const context = bindChat(s);
            const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
            const memory = kinds.get("memoryTranslateMedia")!;
            const settings = s.store.get(memory, "main")!;
            s.store.put(memory, "main", { ...(settings.data as object), hypaV3: true }, settings.revision);
            const ui = kinds.get("ui")!;
            s.store.put(
                ui,
                "main",
                {
                    ...(s.store.get(ui, "main")!.data as object),
                    memoryAlgorithmType: mode === "structuredMemory" ? "hypaV3" : "structuredMemory",
                },
                s.store.get(ui, "main")!.revision,
            );
            s.store.applyChanges({
                chats: [
                    {
                        characterId,
                        chatId,
                        baseRevision: s.store.chatRevision(characterId, chatId),
                        ops: [{ op: "meta", set: { memoryMode: mode, memoryEnabled: true } }],
                    },
                ],
            });
            context.chatRevision = s.store.chatRevision(characterId, chatId)!;
            const tasks = s.context.memoryTasks!;
            const ref = { chaId: characterId, chatId };
            const lease = await tasks.acquireSummaryWriter(ref, "admission-test");
            try {
                const accepted = await answer(
                    await s.json("/api/generations", {
                        kind: "command",
                        clientId: "tab",
                        context,
                        command:
                            type === "memoryRecord" ? { type, messageId: "a" } : { type, mode: "rebuild", turns: 1 },
                    }),
                );
                await s.context.generationJobs.drain();
                const terminal = s.context.generationJobs.status(accepted.jobId, "tab")?.terminal;
                if (mode === "structuredMemory") {
                    expect(terminal).toMatchObject({ type: "done" });
                    expect(tasks.status(ref)).toMatchObject({ kind: "structuredMemory", state: "queued" });
                    if (type === "memoryRebuild")
                        expect(s.store.memory.rebuild.status(characterId, chatId)).toMatchObject({
                            mode: "rebuild",
                            done: 0,
                            total: 1,
                        });
                } else {
                    expect(terminal).toMatchObject({
                        type: "error",
                        status: 400,
                        message: "Structured memory is not this chat's memory",
                    });
                    expect(tasks.status(ref)).toBeNull();
                    expect(s.store.memory.rebuild.status(characterId, chatId)).toBeNull();
                }
                expect(s.store.memory.readContents(characterId, chatId)!.events).toEqual([]);
            } finally {
                tasks.cancel(ref);
                lease.release();
            }
        }
    },
);

it.each(["fresh", "backfill"] as const)("reads only the bodies needed to preview and start a %s run", async (mode) => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const s = await server({ memoryTaskOptions: { now: () => 1 } });
    const context = bindChat(s);
    s.store.applyChanges({
        chats: [
            {
                characterId,
                chatId,
                baseRevision: context.chatRevision,
                ops: [{ op: "meta", set: { memoryMode: "structuredMemory", memoryEnabled: true } }],
            },
        ],
    });
    context.chatRevision = s.store.chatRevision(characterId, chatId)!;
    s.write({
        pages: [page("live"), { ...page("trash"), trashedAt: 1 }],
        events: [event("old")],
        threads: [{ id: "thread", title: "Promise", who: [], state: "open" }],
        facts: [
            {
                id: "fact",
                fact: "Gate",
                visibility: "common",
                holders: [],
                quote: "Gate",
                provenance: [],
                sources: [],
                locked: true,
                updatedAt: 1,
            },
        ],
    });
    const tasks = s.context.memoryTasks!;
    const ref = { chaId: characterId, chatId };
    const lease = await tasks.acquireSummaryWriter(ref, "inspect-staging");
    const kinds = ["pages", "events", "threads", "facts"];
    const needed = mode === "fresh" ? 0 : 1;
    try {
        const cost = observeMemoryRows(kinds);
        try {
            expect(await answer(await s.request(`${base}/cost?mode=${mode}&turns=1`))).toMatchObject({ calls: 1 });
            expect.soft(cost.bodies).toEqual({ pages: 0, events: needed, threads: 0, facts: 0 });
            expect.soft(cost.metadata).toEqual({ pages: 0, events: needed, threads: 0, facts: 0 });
        } finally {
            cost.restore();
        }
        const start = observeMemoryRows(kinds);
        try {
            const accepted = await answer(
                await s.json("/api/generations", {
                    kind: "command",
                    clientId: "tab",
                    context,
                    command: { type: "memoryRebuild", mode, turns: 1 },
                }),
            );
            await s.context.generationJobs.drain();
            expect(s.context.generationJobs.status(accepted.jobId, "tab")?.terminal).toMatchObject({ type: "done" });
            expect(start.bodies).toEqual({ pages: needed, events: needed, threads: 0, facts: 0 });
        } finally {
            start.restore();
        }
        const staged = readRecordSet(s.store.memory.rebuild.staged, characterId, chatId);
        expect(staged).toMatchObject({
            pages: mode === "fresh" ? [] : [page("live")],
            events: [],
            threads: [],
            facts: [],
        });
    } finally {
        tasks.cancel(ref);
        lease.release();
    }
});

it("refuses held rebuild starts and resumes through the same job admission as record now and still abandons", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const s = await server({ memoryTaskOptions: { now: () => 1 } });
    storeAdoptionChat(s, {
        summaries: [{ text: "Adopt or decline first", chatMemos: ["m0", "m1"], isImportant: false }],
    });
    const context = bindChat(s);
    const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
    for (const [name, id, fields] of [
        ["ui", "main", { memoryAlgorithmType: "structuredMemory" }],
        ["characters", characterId, { supaMemory: true }],
    ] as const) {
        const kind = kinds.get(name)!;
        const row = s.store.get(kind, id)!;
        s.store.put(kind, id, { ...(row.data as object), ...fields }, row.revision);
    }
    const before = memorySnapshot(s, chatId);
    for (const resume of [false, true]) {
        if (resume) stageRun(s);
        const accepted = await answer(
            await s.json("/api/generations", {
                kind: "command",
                clientId: "tab",
                context,
                command: resume
                    ? { type: "memoryRebuild", resume: true }
                    : { type: "memoryRebuild", mode: "rebuild", turns: 1 },
            }),
        );
        await s.context.generationJobs.drain();
        expect(s.context.generationJobs.status(accepted.jobId, "tab")?.terminal).toMatchObject({
            type: "error",
            status: 409,
            message: expect.stringContaining("Adopt or decline"),
        });
        expect(memorySnapshot(s, chatId)).toEqual(before);
        if (!resume) expect(s.store.memory.rebuild.status(characterId, chatId)).toBeNull();
    }
    expect(
        await answer(
            await s.json(`${base}/rebuild/abandon`, {
                runId: s.store.memory.rebuild.status(characterId, chatId)!.runId,
            }),
        ),
    ).toMatchObject({
        abandoned: true,
    });
    expect(memorySnapshot(s, chatId)).toEqual(before);
});

it("serves default frames and format and rules only to authenticated requests in the current epoch", async () => {
    const s = await server();
    const route = "/api/memory/structured/default-prompts";
    const anonymous = await s.app.request(route, { headers: { "x-resource-epoch": s.epoch } });
    expect(anonymous.status).toBe(400);
    for (const epoch of [null, "stale"]) {
        expect((await s.request(route, {}, epoch)).status).toBe(412);
    }
    const body = await answer(await s.request(route));
    const slots = {
        analysis: analysisSlots({
            language: "English",
            cast: [],
            scene: null,
            threads: [],
            messages: [],
            window: { messages: [], sources: [] },
            speaker: () => "C",
            previousTitle: undefined,
        }),
        patch: patchSlots({ language: "English", rows: [], event: event("e") }),
    };
    for (const call of ["analysis", "patch"] as const) {
        expect(body[call].frame).toBe(defaultPrompts()[call].frame);
        expect(body[call].frame).toContain("<|im_start|>system");
        for (const name of Object.keys(slots[call])) expect(body[call].frame).toContain(`{{slot::${name}}}`);
        expect(body[call].format).toBe(slots[call].format);
        expect(body[call].rules).toBe(defaultPrompts()[call].rules);
        expect(body[call].format).toContain("JSON");
        expect(body[call].rules).toContain("Rules:");
    }
    expect(body.analysis.rules).toBe(slots.analysis.rules);
});

it("screens rebuild, backfill and record cost previews against current preset lists", async () => {
    const s = await server();
    bindChat(s);
    const kind = createKindRegistry(DEFAULT_RESOURCE_KINDS).get("hypaV3Presets")!;
    const record = s.store.get(kind, "main")!;
    const data = record.data as { selectedId: string; items: { id: string; settings: Record<string, unknown> }[] };
    s.store.put(
        kind,
        "main",
        {
            ...data,
            items: data.items.map((item) => ({
                ...item,
                settings: { ...item.settings, structured: { screening: { refusal: ["GATE OPENS"], format: [] } } },
            })),
        },
        record.revision,
    );
    for (const query of ["mode=rebuild&turns=1", "mode=backfill&turns=1", "mode=record&turns=1&through=a"]) {
        expect(await answer(await s.request(`${base}/cost?${query}`))).toEqual({
            calls: 0,
            messages: 0,
            estimatedTokens: 0,
        });
    }
    const latest = s.store.get(kind, "main")!;
    s.store.put(kind, "main", data, latest.revision);
    expect(await answer(await s.request(`${base}/cost?mode=rebuild&turns=1`))).toMatchObject({ calls: 1, messages: 2 });
});

it("reads the bound writer model, persona and chat modules, and omits unresolved bindings", async () => {
    const s = await server();
    const binding = bindChat(s);
    const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
    const replace = (name: string, update: (data: any) => any) => {
        const kind = kinds.get(name)!;
        const record = s.store.get(kind, "main")!;
        s.store.put(kind, "main", update(record.data), record.revision);
    };
    const meta = (set: Record<string, unknown>) =>
        s.store.applyChanges({
            chats: [
                {
                    characterId,
                    chatId,
                    baseRevision: s.store.chatRevision(characterId, chatId),
                    ops: [{ op: "meta", set }],
                },
            ],
        });
    const triggerModule = {
        id: "writer-trigger",
        name: "Writer trigger",
        description: "",
        lowLevelAccess: true,
        trigger: [
            {
                comment: "Writer request",
                type: "request",
                conditions: [],
                lowLevelAccess: true,
                effect: [{ type: "v2SetVar", indent: 0, var: "seen", operator: "=", value: "1", valueType: "value" }],
            },
        ],
    };
    s.store.put(kinds.get("modules")!, "main", [triggerModule], null);
    replace("modelProfiles", (data) => [
        ...data,
        {
            ...data[0],
            modelId: "reverse_proxy",
            id: "bound-plugin",
            customAPIFormat: LLMFormat.Plugin,
            currentPluginProvider: "writer-provider",
        },
    ]);
    replace("modelPresets", (data) => [
        ...data,
        {
            ...data[0],
            id: "bound-model",
            seperateModelsForAxModels: true,
            auxSlots: { memory: { profileId: "bound-plugin" } },
        },
    ]);
    replace("personas", (data) => [...data, { ...data[0], id: "bound-persona", modules: [] }]);
    replace("presets", (data) => [...data, { ...data[0], id: "bound-prompt" }]);
    meta({ modelPresetId: "bound-model", promptPresetId: "bound-prompt", bindedPersona: "bound-persona" });
    const read = async (expected: "pluginModel" | "requestTrigger" | null | undefined) => {
        const contents = await answer(await s.request(base));
        expect(contents).toMatchObject({ pages: [], events: [], threads: [], runs: [] });
        if (expected === undefined) expect(contents).not.toHaveProperty("writerBlockingReason");
        else expect(contents).toHaveProperty("writerBlockingReason", expected);
    };
    await read("pluginModel");
    // Selected settings may differ: only this chat's bound records decide its warning.
    replace("modelPresets", (data) =>
        data.map((preset: any) => ({
            ...preset,
            seperateModelsForAxModels: preset.id === binding.modelPresetId,
            auxSlots: preset.id === binding.modelPresetId ? { memory: { profileId: "bound-plugin" } } : {},
        })),
    );
    replace("personas", (data) =>
        data.map((persona: any) => ({
            ...persona,
            modules: persona.id === binding.personaId ? [triggerModule.id] : [],
        })),
    );
    replace("presets", (data) =>
        data.map((preset: any) => ({
            ...preset,
            moduleIntergration: preset.id === binding.presetId ? triggerModule.id : "",
        })),
    );
    await read(null);
    replace("presets", (data) => data.map((preset: any) => ({ ...preset, moduleIntergration: triggerModule.id })));
    await read("requestTrigger");
    replace("presets", (data) => data.map((preset: any) => ({ ...preset, moduleIntergration: "" })));
    replace("personas", (data) => data.map((persona: any) => ({ ...persona, modules: [triggerModule.id] })));
    await read("requestTrigger");
    replace("personas", (data) => data.map((persona: any) => ({ ...persona, modules: [] })));
    meta({ modules: [triggerModule.id] });
    await read("requestTrigger");
    meta({ modules: [] });
    await read(null);
    meta({ promptPresetId: "deleted-prompt" });
    await read(undefined);
});

it("answers the bound writer rule without reading any chat messages", async () => {
    const s = await server();
    bindChat(s);
    const queries: string[] = [];
    const spies = (["get", "all", "iterate"] as const).map((method) => {
        const original = StatementSync.prototype[method];
        return vi.spyOn(StatementSync.prototype, method).mockImplementation(function (
            this: StatementSync,
            ...args: unknown[]
        ) {
            queries.push(this.sourceSQL);
            return Reflect.apply(original, this, args);
        });
    });
    try {
        expect(await answer(await s.request(base))).toHaveProperty("writerBlockingReason", null);
        expect(queries.filter((sql) => /\bmessages\b/i.test(sql))).toEqual([]);
    } finally {
        spies.forEach((spy) => spy.mockRestore());
    }
});
