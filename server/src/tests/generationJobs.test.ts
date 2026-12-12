// @vitest-environment node
import { createHash } from "node:crypto";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Hono, type MiddlewareHandler } from "hono";
import { describe, expect, it, vi } from "vitest";
import { normalizeCharacter } from "../../../shared/characters.ts";
import type { loreBook } from "../../../shared/database.ts";
import { GENERATION_KINDS } from "../../../shared/jobs.ts";
import { translationSourceHash } from "../../../shared/translation/hash.ts";
import { storedTranslation } from "../../../shared/translation/messageTranslation.ts";
import {
    failureOf,
    GenerationJobEndedError,
    GenerationRunnerError,
    JOB_ABORT_GRACE_MS,
    JOB_DONE_GRACE_MS,
    JobWriteConflictError,
    KEPT_OUTCOME_MS,
    markFailure,
    MAX_KEPT_MESSAGE_BYTES,
    MAX_KEPT_OUTCOMES,
    type RunningJob,
} from "../jobs/generationJobs.ts";
import { createAuthStore } from "../routes/auth.ts";
import { registerChatTrashRoutes } from "../routes/chatTrash.ts";
import { registerGenerationRoutes } from "../routes/generations.ts";
import type { AppEnv } from "../types.ts";
import { installSnapshot } from "./stagedRestore.ts";
import { json, sleep, waitFor } from "./testSupport.ts";
import {
    withResolvers,
    kinds,
    characters,
    ref,
    group,
    begin,
    aborted,
    checkpoint,
    cleanups,
    setup,
} from "./generationJobsHarness.ts";

// The generation job registry (`server/src/jobs/generationJobs.ts`) in process, with a fake runner
// per test: admission, the job's write capability (lock handoff, rollback, the one F-b retry, the
// fence outcomes), the end of a job (one terminal, dead capabilities, released locks and slot), the
// abort deadline, the outcome kept after the job is collected, maintenance, and shutdown. The routes
// and the owner socket are covered by `generations.test.ts`.

describe("preview request identity", () => {
    it("distinguishes OOC exchanges while replaying receipts made without an OOC field", async () => {
        const s = setup({ receipts: true, now: () => 1000 });
        const body = { kind: "preview" as const, clientId: "tab", requestId: "legacy-preview", context: s.context() };
        // The pre-OOC wire identity includes absent legacy fields as null, with sorted keys.
        const legacyFingerprint = createHash("sha256")
            .update(
                '{"characterId":"c","chatId":"k","command":null,"continueMessageId":null,"input":"","kind":"preview","rerollMessageId":null,"userMessageId":null}',
            )
            .digest("hex");
        s.receipts!.admit({
            jobId: "legacy-job",
            requestId: body.requestId,
            clientId: "tab",
            epoch: s.store.epoch(),
            kind: "preview",
            characterId: "c",
            chatId: "k",
            admittedAt: 1000,
            fingerprint: legacyFingerprint,
        });
        s.receipts!.end("legacy-job", 1000, {
            jobId: "legacy-job",
            kind: "preview",
            state: "ended",
            characterId: "c",
            chatId: "k",
            epoch: s.store.epoch(),
            terminal: { type: "done", epoch: s.store.epoch(), revision: s.revision() },
        });
        expect(s.jobs.create(body, s.store.epoch())).toMatchObject({ ok: true, jobId: "legacy-job", replayed: true });

        const started = withResolvers<void>();
        const pending = s.run(async (job) => {
            started.resolve();
            await aborted(job);
        });
        const ooc = { ...body, requestId: "ooc-preview", context: { ...body.context, oocExchangeId: "first" } };
        const first = s.jobs.create(ooc, s.store.epoch());
        expect(first).toMatchObject({ ok: true });
        if (!first.ok) throw new Error(JSON.stringify(first));
        await started.promise;
        expect(s.jobs.create(ooc, s.store.epoch())).toMatchObject({ ok: true, jobId: first.jobId, replayed: true });
        expect(
            s.jobs.create({ ...ooc, context: { ...ooc.context, oocExchangeId: "second" } }, s.store.epoch()),
        ).toMatchObject({ ok: false, status: 409, body: { error: "requestIdReused" } });
        s.jobs.beginShutdown();
        await pending;
    });
});

describe("admission", () => {
    const lore = (id: string, comment = "", key = ""): loreBook => ({
        id,
        comment,
        key,
        secondkey: "",
        content: "Frozen lore",
        insertorder: 100,
        mode: "normal",
        alwaysActive: false,
        selective: false,
    });

    it("refuses a new generation for a trashed chat and replays a previously admitted request", async () => {
        const s = setup({ receipts: true });
        const app = new Hono<AppEnv>();
        const auth = createAuthStore(s.dir, { bypass: true });
        const limiter: MiddlewareHandler<AppEnv> = (_, next) => next();
        registerGenerationRoutes(app, { jobs: s.jobs, auth, limiter });
        registerChatTrashRoutes(app, {
            store: s.store,
            auth,
            limiter,
            maintenance: s.snapshots.gate,
            chatHeld: (characterId, chatId) => s.jobs.chatBusy(characterId, chatId),
        });
        const post = (url: string, body: unknown) =>
            app.request(url, json(body, { "x-resource-epoch": s.store.epoch() }));
        const request = { kind: "send", context: s.context(), clientId: "tab", requestId: "original-send" };
        const finished = s.run(async (job) => {
            job.emit({ type: "done", messageId: "r", revision: s.revision() });
        });
        const admitted = await post("/api/generations", request);
        expect(admitted.status).toBe(200);
        const { jobId } = (await admitted.json()) as { jobId: string };
        await finished;
        await s.jobs.drain();

        const trashed = await post("/api/chat-trash/trash", { ...ref, revision: s.revision() });
        expect(trashed.status, await trashed.clone().text()).toBe(200);
        const fresh = await post("/api/generations", {
            ...request,
            context: s.context(),
            requestId: "new-send",
        });
        expect(fresh.status).toBe(409);
        expect(await fresh.json()).toEqual({ error: "chatTrashed" });
        const replay = await post("/api/generations", request);
        expect(replay.status).toBe(200);
        expect(await replay.json()).toMatchObject({
            jobId,
            replayed: true,
            status: { terminal: { type: "done" } },
        });
    });

    it("checks the epoch, the chat, a running job (before staleness), and the revision, in that order", async () => {
        const { jobs, store, context, create, run, ended } = setup();
        const stale = { ...context(), chatRevision: "00000000-0000-4000-8000-000000000000:1:1" };
        expect(jobs.create({ kind: "send", context: stale, clientId: "tab" }, "wrong")).toMatchObject({
            ok: false,
            status: 412,
            body: { error: "EpochMismatch", epoch: store.epoch() },
        });
        expect(
            jobs.create({ kind: "send", context: { ...context(), chatId: "nope" }, clientId: "tab" }, store.epoch()),
        ).toMatchObject({ ok: false, status: 404 });
        expect(jobs.create({ kind: "send", context: stale, clientId: "tab" }, store.epoch())).toMatchObject({
            ok: false,
            status: 409,
            body: { error: "stale" },
        });
        const finished = run(async (job) => {
            await aborted(job);
        });
        const jobId = create();
        // Busy wins over stale: a reloaded tab with an old revision still learns the job id.
        expect(jobs.create({ kind: "send", context: stale, clientId: "other" }, store.epoch())).toEqual({
            ok: false,
            status: 409,
            body: { error: "chatBusy", jobId },
        });
        // A command job takes the slot too; another chat is free.
        expect(
            jobs.create(
                { kind: "command", context: context(), clientId: "tab", command: { type: "button", data: "" } },
                store.epoch(),
            ),
        ).toMatchObject({
            ok: false,
            status: 409,
        });
        const other = jobs.create(
            {
                kind: "send",
                context: { ...context(), chatId: "j", chatRevision: store.chatRevision("c", "j")! },
                clientId: "tab",
            },
            store.epoch(),
        );
        expect(other.ok).toBe(true);
        expect(jobs.status(jobId, "tab")).toEqual({
            jobId,
            kind: "send",
            characterId: "c",
            chatId: "k",
            epoch: store.epoch(),
            state: "running",
        });
        expect(jobs.status(jobId, "other")).toBeNull();
        expect(jobs.abort(jobId, "other")).toBeNull();
        expect(jobs.abort(jobId, "tab")).toBe(true);
        await finished;
        await ended(jobId);
        expect(jobs.abort(jobId, "tab")).toBe(false);
        // The slot is free again once the job ended.
        expect(jobs.create({ kind: "send", context: context(), clientId: "tab" }, store.epoch()).ok).toBe(true);
    });

    // A job of any kind runs on its chat's complete binding or not at all.
    it("refuses a chat whose binding is not complete (with its problems) or whose ids differ from the context's, after busy and stale, for a preview too", async () => {
        const { jobs, store, context, create, run, ended } = setup();
        const loose = { ...context(), chatId: "loose", chatRevision: store.chatRevision("c", "loose")! };
        const incomplete = {
            ok: false,
            status: 409,
            body: {
                error: "chatBindingIncomplete",
                problems: [
                    { field: "modelPresetId", reason: "unset" },
                    { field: "promptPresetId", reason: "unset" },
                    { field: "personaId", reason: "unset" },
                ],
            },
        };
        expect(jobs.create({ kind: "send", context: loose, clientId: "tab" }, store.epoch())).toEqual(incomplete);
        expect(jobs.create({ kind: "preview", context: loose, clientId: "tab" }, store.epoch())).toEqual(incomplete);
        expect(
            jobs.create(
                { kind: "command", context: loose, clientId: "tab", command: { type: "button", data: "" } },
                store.epoch(),
            ),
        ).toEqual(incomplete);
        const other = { ...context(), personaId: "other" };
        expect(jobs.create({ kind: "send", context: other, clientId: "tab" }, store.epoch())).toEqual({
            ok: false,
            status: 409,
            body: { error: "chatBindingMismatch" },
        });
        expect(jobs.create({ kind: "previewPrompt", context: other, clientId: "tab" }, store.epoch())).toMatchObject({
            status: 409,
            body: { error: "chatBindingMismatch" },
        });
        // Staleness and a running job are answered first (a reloaded tab learns the job id).
        expect(
            jobs.create(
                {
                    kind: "send",
                    context: { ...other, chatRevision: "00000000-0000-4000-8000-000000000000:1:1" },
                    clientId: "tab",
                },
                store.epoch(),
            ),
        ).toMatchObject({ status: 409, body: { error: "stale" } });
        const finished = run(async (job) => {
            await aborted(job);
        });
        const jobId = create();
        expect(jobs.create({ kind: "send", context: other, clientId: "other" }, store.epoch())).toEqual({
            ok: false,
            status: 409,
            body: { error: "chatBusy", jobId },
        });
        expect(jobs.abort(jobId, "tab")).toBe(true);
        await finished;
        await ended(jobId);
        expect(jobs.status(jobId, "tab")?.state).toBe("ended");
        // Nothing ran for the refused ones: no job of chat `loose` exists, and its slot is free.
        expect(jobs.create({ kind: "send", context: loose, clientId: "tab" }, store.epoch())).toEqual(incomplete);
    });

    it("refuses every job kind for orphaned lore overrides, naming them by comment, key, then id, without creating or running a job", async () => {
        vi.useFakeTimers();
        const { jobs, store, context, revision, run } = setup();
        const runner = vi.fn(async () => {});
        void run(runner);
        store.applyChanges({
            chats: [
                group(revision(), [
                    {
                        op: "meta",
                        set: {
                            loreOverrides: [
                                { entry: lore("deleted-title", "Lost title", "Ignored key"), off: false },
                                { entry: lore("deleted-key", "", "Lost key"), off: false },
                                { entry: lore("deleted-off"), off: true },
                            ],
                        },
                    },
                ]),
            ],
        });
        const before = store.readRefs([], { chats: [{ characterId: "c", id: "k" }] });

        for (const kind of GENERATION_KINDS) {
            if (kind === "group") continue;
            const body =
                kind === "command"
                    ? { kind, context: context(), clientId: "tab", command: { type: "button" as const, data: "" } }
                    : { kind, context: context(), clientId: "tab" };
            expect(jobs.create(body, store.epoch()), kind).toEqual({
                ok: false,
                status: 409,
                body: {
                    error: "chatLoreOverrideOrphaned",
                    entries: [
                        { id: "deleted-title", name: "Lost title" },
                        { id: "deleted-key", name: "Lost key" },
                        { id: "deleted-off", name: "deleted-off" },
                    ],
                },
            });
        }

        expect(jobs.live()).toBe(0);
        await jobs.drain();
        expect(runner).not.toHaveBeenCalled();
        expect(store.readRefs([], { chats: [{ characterId: "c", id: "k" }] })).toEqual(before);
    });

    it("admits chats with no overrides or with every override id in the owner's lore, including off entries", async () => {
        vi.useFakeTimers();
        const { jobs, store, context, revision, run } = setup();
        const runner = vi.fn(async (job: RunningJob) => {
            job.emit({ type: "done", revision: job.context.chatRevision });
        });
        void run(runner);
        store.applyChanges({
            ops: [
                {
                    kind: characters,
                    id: "c",
                    baseRevision: store.get(characters, "c")!.revision,
                    data: { chaId: "c", name: "C", globalLore: [lore("kept"), lore("disabled")] },
                },
            ],
            chats: [
                group(revision(), [
                    {
                        op: "meta",
                        set: {
                            loreOverrides: [
                                { entry: lore("kept", "Chat's frozen title"), off: false },
                                { entry: lore("disabled"), off: true },
                            ],
                        },
                    },
                ]),
            ],
        });

        for (const chatId of ["k", "j"]) {
            expect(
                jobs.create(
                    {
                        kind: "send",
                        context: { ...context(), chatId, chatRevision: store.chatRevision("c", chatId)! },
                        clientId: "tab",
                    },
                    store.epoch(),
                ),
            ).toEqual({ ok: true, jobId: expect.any(String) });
            await jobs.drain();
        }
        expect(runner).toHaveBeenCalledTimes(2);
    });

    it("refuses a group chat with lore overrides as groupArchived before checking its overrides", async () => {
        vi.useFakeTimers();
        const { jobs, store, context, revision, run } = setup();
        const runner = vi.fn(async (job: RunningJob) => {
            job.emit({ type: "done", revision: job.context.chatRevision });
        });
        void run(runner);
        store.applyChanges({
            ops: [
                {
                    kind: characters,
                    id: "c",
                    baseRevision: store.get(characters, "c")!.revision,
                    data: {
                        chaId: "c",
                        type: "group",
                        name: "Group",
                        characters: ["member"],
                        useCharacterLore: true,
                        globalLore: [lore("group-only")],
                    },
                },
                {
                    kind: characters,
                    id: "member",
                    baseRevision: null,
                    data: { chaId: "member", name: "Member", globalLore: [lore("member-only")] },
                },
            ],
            chats: [
                group(revision(), [
                    {
                        op: "meta",
                        set: { loreOverrides: [{ entry: lore("member-only", "Member lore"), off: false }] },
                    },
                ]),
            ],
        });
        const createGroupJob = () => jobs.create({ kind: "send", context: context(), clientId: "tab" }, store.epoch());
        // A member-only id would be orphaned; the archived owner is refused first.
        expect(createGroupJob()).toEqual({ ok: false, status: 409, body: { error: "groupArchived" } });
        expect(jobs.live()).toBe(0);
        await jobs.drain();
        expect(runner).not.toHaveBeenCalled();

        store.applyChanges({
            chats: [
                group(revision(), [
                    {
                        op: "meta",
                        set: { loreOverrides: [{ entry: lore("group-only"), off: false }] },
                    },
                ]),
            ],
        });
        // A group-only id would be admitted; the archived owner is still refused.
        expect(createGroupJob()).toEqual({ ok: false, status: 409, body: { error: "groupArchived" } });
        expect(jobs.live()).toBe(0);
        await jobs.drain();
        expect(runner).not.toHaveBeenCalled();
    });
});

describe("the write capability", () => {
    it("hands a message from one generation to the next in one write and releases it only when the owning generation's final applies", async () => {
        const { jobs, store, create, run, ended, owner, revision, text } = setup();
        const clientWrite = (value: string) =>
            store.applyChanges({ chats: [group(revision(), [{ op: "setText", id: "r", text: value }])] });
        const outcome = run(async (job) => {
            const first = job.write(() => ({
                chats: [group(revision(), [begin("r", "g1"), checkpoint("r", "g1", 1, "one")])],
            }));
            expect(first.chats[0].checkpoints).toEqual(["applied"]);
            expect(owner("r")).toBe("g1");
            expect(() => clientWrite("mine")).toThrow(/conflict/i);
            // The final of g1 and the begin of g2 in one write: g2 keeps the message.
            const handoff = job.write(() => ({
                chats: [group(revision(), [checkpoint("r", "g1", 2, "one two", true), begin("r", "g2")])],
            }));
            expect(handoff.chats[0].checkpoints).toEqual(["applied"]);
            expect(owner("r")).toBe("g2");
            expect(() => clientWrite("mine")).toThrow(/conflict/i);
            expect(text("r")).toBe("one two");
            // A late g1 final is ignored by the fence and does not release g2; a replay of g2 is a
            // duplicate and does not either.
            expect(
                job.write(() => ({ chats: [group(revision(), [checkpoint("r", "g1", 9, "late", true)])] })).chats[0]
                    .checkpoints,
            ).toEqual(["ignored"]);
            job.write(() => ({ chats: [group(revision(), [checkpoint("r", "g2", 1, "two")])] }));
            expect(
                job.write(() => ({ chats: [group(revision(), [checkpoint("r", "g2", 1, "two")])] })).chats[0]
                    .checkpoints,
            ).toEqual(["duplicate"]);
            expect(owner("r")).toBe("g2");
            expect(text("r")).toBe("two");
            // g2's applied final releases the message: the client's write applies.
            job.write(() => ({ chats: [group(revision(), [checkpoint("r", "g2", 2, "two three", true)])] }));
            expect(owner("r")).toBeNull();
            expect(clientWrite("mine").chats[0].revision).toBeTruthy();
            expect(text("r")).toBe("mine");
            job.emit({ type: "done", revision: revision(), messageId: "r" });
        });
        const jobId = create();
        await outcome;
        await ended(jobId);
        expect(jobs.status(jobId, "tab")?.terminal).toMatchObject({ type: "done", messageId: "r" });
    });

    it("restores every owner it replaced when an acquisition or the write fails, and retries exactly once on a resource-only conflict", async () => {
        const { store, lock, create, run, ended, owner, revision } = setup();
        lock.addToken("other");
        lock.acquire({ ...ref, messageId: "u" }, { jobId: "J9", generationId: "g9", token: "other" });
        const character = () => store.get(characters, "c")!;
        const outcome = run(async (job) => {
            // The second acquisition fails: the first is undone.
            expect(() =>
                job.write(() => ({ chats: [group(revision(), [begin("r", "gA"), begin("u", "gB")])] })),
            ).toThrow("Another generation job owns this message");
            expect(owner("r")).toBeNull();
            expect(owner("u")).toBe("g9");
            // The store refuses the write (a begin on a missing message): the acquired lock is undone,
            // and a chat conflict is never retried.
            let builds = 0;
            expect(() =>
                job.write(() => {
                    builds += 1;
                    return { chats: [group(revision(), [begin("r", "gA"), begin("zz", "gA")])] };
                }),
            ).toThrow(JobWriteConflictError);
            expect(builds).toBe(1);
            expect(owner("r")).toBeNull();
            // A resource-only conflict: `build` runs again and the second attempt applies.
            builds = 0;
            const stale = character().revision;
            store.put(characters, "c", { chaId: "c", name: "edited elsewhere" }, stale);
            const applied = job.write(() => {
                builds += 1;
                return {
                    ops: [
                        {
                            kind: characters,
                            id: "c",
                            baseRevision: builds === 1 ? stale : character().revision,
                            data: { chaId: "c", name: `patched ${builds}` },
                        },
                    ],
                    chats: [group(revision(), [begin("r", "gA"), checkpoint("r", "gA", 1, "a")])],
                };
            });
            expect(builds).toBe(2);
            expect(applied.results[0].revision).toBe(character().revision);
            expect(character().data).toEqual(normalizeCharacter({ chaId: "c", name: "patched 2" }));
            expect(owner("r")).toBe("gA");
            // A second conflict fails the write, with every owner of this write restored (r keeps gA
            // from before, u is still the other job's).
            builds = 0;
            let error: unknown;
            try {
                job.write(() => {
                    builds += 1;
                    return {
                        ops: [{ kind: characters, id: "c", baseRevision: stale, data: { chaId: "c", name: "never" } }],
                        chats: [group(revision(), [begin("r", "gB")])],
                    };
                });
            } catch (e) {
                error = e;
            }
            expect(error).toBeInstanceOf(JobWriteConflictError);
            expect((error as JobWriteConflictError).conflicts).toEqual([
                { kind: "characters", id: "c", revision: character().revision },
            ]);
            expect(builds).toBe(2);
            expect(owner("r")).toBe("gA");
            expect(owner("u")).toBe("g9");
            // A conflict naming a chat beside a resource is not retried either.
            builds = 0;
            expect(() =>
                job.write(() => {
                    builds += 1;
                    return {
                        ops: [{ kind: characters, id: "c", baseRevision: stale, data: { chaId: "c" } }],
                        chats: [group(revision(), [{ op: "setText", id: "u", text: "x" }])],
                    };
                }),
            ).toThrow(JobWriteConflictError);
            expect(builds).toBe(1);
            job.emit({ type: "done", revision: revision() });
        });
        const jobId = create();
        await outcome;
        await ended(jobId);
        // The job's end releases its own lock only.
        expect(owner("r")).toBeNull();
        expect(owner("u")).toBe("g9");
    });
});

describe("the end of a job", () => {
    it.each([
        { reason: "aborted", partial: "", append: false, editSource: true },
        { reason: "shutdown", partial: "Partial", append: true, editSource: false },
    ])(
        "rolls back a pending in-place reroll before the forced terminal ($reason)",
        async ({ reason, partial, append, editSource }) => {
            vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
            const s = setup();
            const read = () => s.store.readRefs([], { chats: [{ characterId: "c", id: "k" }] }).chats[0].data!;
            const chat = read();
            const checkpointBefore = { before: { $x: "0" }, after: { $x: "1" } };
            const original = {
                ...chat.message[1],
                data: "Original",
                translation: {
                    text: "원본",
                    sourceHash: translationSourceHash("Original"),
                    targetLanguage: "ko",
                    translatedAt: 1,
                    edited: true,
                },
            };
            chat.message[1] = { ...original, scriptstateCheckpoint: checkpointBefore };
            chat.scriptstate = { $x: "1", $shared: "initial" };
            s.store.applyChanges({ chats: [group(s.revision(), [{ op: "replace", chat }])] });
            if (editSource) {
                s.store.applyChanges({ chats: [group(s.revision(), [{ op: "setText", id: "r", text: "Edited" }])] });
            }
            const before = read().message[1];
            const entered = withResolvers<void>();
            const finish = withResolvers<void>();
            const outcome = s.run(async (job) => {
                job.write(
                    () => ({
                        chats: [
                            group(s.revision(), [
                                { op: "patchMessage", id: "r", set: { data: "" } },
                                { op: "setTranslation", id: "r", translation: null },
                                { op: "meta", merge: { scriptstate: { $x: "0", $shared: "job", $new: "job" } } },
                                begin("r", "g"),
                            ]),
                        ],
                    }),
                    { rerollAttempt: { ...ref, messageId: "r", generationId: "g", action: "begin" } },
                );
                if (partial) {
                    job.write(() => ({ chats: [group(s.revision(), [checkpoint("r", "g", 3, partial)])] }));
                }
                entered.resolve();
                await finish.promise;
                expect(() => job.write(() => ({ chats: [] }))).toThrow(GenerationJobEndedError);
            });
            const started = s.jobs.create(
                {
                    kind: "reroll",
                    context: { ...s.context(), rerollMessageId: "r" },
                    clientId: "tab",
                },
                s.store.epoch(),
            );
            if (!started.ok) throw new Error(JSON.stringify(started));
            try {
                await Promise.race([entered.promise, outcome]);
                s.store.applyChanges({
                    chats: [group(s.revision(), [{ op: "meta", merge: { scriptstate: { $shared: "foreign" } } }])],
                });
                if (append) {
                    s.store.applyChanges({
                        chats: [
                            group(s.revision(), [
                                {
                                    op: "append",
                                    messages: [{ chatId: "next", role: "user", data: "Next" }],
                                    anchor: { end: true },
                                },
                            ]),
                        ],
                    });
                }
                if (reason === "shutdown") s.jobs.beginShutdown();
                else expect(s.jobs.abort(started.jobId, "tab")).toBe(true);
                await vi.advanceTimersByTimeAsync(JOB_ABORT_GRACE_MS - 1);
                expect(s.owner("r")).toBe("g");
                expect(s.text("r")).toBe(partial);
                await vi.advanceTimersByTimeAsync(1);
                await s.jobs.drain();
                expect(s.jobs.status(started.jobId, "tab")?.terminal).toMatchObject({ type: "error", reason });
                expect(s.owner("r")).toBeNull();
                expect(read().message[1]).toEqual(append ? original : before);
                expect(read().scriptstate).toEqual({ $x: "1", $shared: "foreign" });
                if (editSource) {
                    expect(storedTranslation(read().message[1])).toBeNull();
                    s.store.applyChanges({
                        chats: [group(s.revision(), [{ op: "setText", id: "r", text: original.data }])],
                    });
                    expect(storedTranslation(read().message[1])).toBe(original.translation.text);
                }
                const db = new DatabaseSync(path.join(s.dir, "data", "resources.sqlite"), { readOnly: true });
                try {
                    expect(db.prepare("SELECT generationFinal FROM messages WHERE id = 'r'").get()).toEqual({
                        generationFinal: 1,
                    });
                    expect(db.prepare("SELECT count(*) AS n FROM chatRerollAttempts").get()).toEqual({ n: 0 });
                } finally {
                    db.close();
                }
            } finally {
                finish.resolve();
                await outcome;
            }
        },
    );

    it("calls the end option once when a runner returns", async () => {
        const onJobEnded = vi.fn();
        const s = setup({ onJobEnded });
        const entered = withResolvers<void>();
        const finish = withResolvers<void>();
        const outcome = s.run(async () => {
            entered.resolve();
            await finish.promise;
        });
        const id = s.create();
        try {
            await entered.promise;
            expect(onJobEnded).not.toHaveBeenCalled();
        } finally {
            finish.resolve();
            await outcome;
            await s.jobs.drain();
        }
        expect(onJobEnded.mock.calls).toEqual([[id]]);
    });

    it("calls the end option once at a forced end even while the runner is pending", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
        const onJobEnded = vi.fn();
        const s = setup({ onJobEnded });
        const entered = withResolvers<void>();
        const finish = withResolvers<void>();
        let returned = false;
        const outcome = s.run(async () => {
            entered.resolve();
            await finish.promise;
            returned = true;
        });
        const id = s.create();
        try {
            await entered.promise;
            expect(s.jobs.abort(id, "tab")).toBe(true);
            await vi.advanceTimersByTimeAsync(JOB_ABORT_GRACE_MS - 1);
            expect(onJobEnded).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(1);
            expect(returned).toBe(false);
            expect(s.jobs.status(id, "tab")?.state).toBe("ended");
            expect(onJobEnded.mock.calls).toEqual([[id]]);
        } finally {
            finish.resolve();
            await outcome;
            await vi.advanceTimersByTimeAsync(0);
        }
        expect(onJobEnded.mock.calls).toEqual([[id]]);
    });

    it("ends once with a terminal, kills every capability, and frees the locks and the slot", async () => {
        const { jobs, lock, create, run, ended, owner, revision, store } = setup();
        let captured!: RunningJob;
        const outcome = run(async (job) => {
            captured = job;
            job.write(() => ({ chats: [group(revision(), [begin("r", "g1"), checkpoint("r", "g1", 1, "one")])] }));
            expect(owner("r")).toBe("g1");
            // Hidden kinds never leave the server.
            expect(() =>
                job.emit({ type: "resource", kind: "llmSecrets", id: "main", revision: "x", data: {} }),
            ).toThrow(/never sent/);
            expect(() => job.emitRecords({ refs: [{ kind: "authRefreshes", id: "main" }] })).toThrow(/never sent/);
            const off = job.onClientMessage(() => {});
            off();
            job.emit({ type: "done", revision: revision(), messageId: "r" });
            // Ended: everything throws now, including a second terminal.
            expect(() => job.emit({ type: "error", message: "late", status: 500, reason: "failed" })).toThrow(
                GenerationJobEndedError,
            );
        });
        const jobId = create();
        await outcome;
        await ended(jobId);
        expect(jobs.status(jobId, "tab")).toMatchObject({ state: "ended", terminal: { type: "done", messageId: "r" } });
        expect(owner("r")).toBeNull();
        expect(lock.chatHolders("c", "k").size).toBe(0);
        expect(() => captured.write(() => ({ chats: [] }))).toThrow(GenerationJobEndedError);
        expect(() => captured.emit({ type: "progress", payload: 1 })).toThrow(GenerationJobEndedError);
        expect(() => captured.emitRecords({ refs: [] })).toThrow(GenerationJobEndedError);
        expect(() => captured.onClientMessage(() => {})).toThrow(GenerationJobEndedError);
        // The message is free for a client, and the chat slot for a new job.
        store.applyChanges({ chats: [group(revision(), [{ op: "setText", id: "r", text: "mine" }])] });
        expect(create()).toBeTruthy();
    });

    it("turns a runner's return, throw, and unserializable result into one safe error terminal, and the tracked lifetime still ends", async () => {
        const { jobs, snapshots, create, run, ended, revision } = setup();
        const outcomes: unknown[] = [];
        for (const [fn, expected] of [
            [
                async () => {},
                { type: "error", reason: "failed", status: 500, message: "The job ended without a result" },
            ],
            [
                async () => {
                    throw new GenerationRunnerError(418, "teapot");
                },
                { type: "error", reason: "failed", status: 418, message: "teapot" },
            ],
            [
                async () => {
                    throw new Error("plain");
                },
                { type: "error", reason: "failed", status: 500, message: "plain" },
            ],
            [
                async (job: RunningJob) => {
                    job.emit({ type: "done", revision: revision(), result: 1n });
                },
                { type: "error", reason: "failed", status: 500 },
            ],
        ] as [(job: RunningJob) => Promise<void>, Record<string, unknown>][]) {
            const outcome = run(fn).catch(() => {});
            const jobId = create();
            await outcome;
            await ended(jobId);
            const terminal = jobs.status(jobId, "tab")!.terminal!;
            expect(terminal).toMatchObject(expected);
            outcomes.push(terminal);
        }
        expect((outcomes[3] as { message: string }).message).toMatch(/could not be sent.*BigInt/);
        // Every job resolved its tracked lifetime: stopping the snapshot manager does not wait.
        await expect(Promise.race([snapshots.stop(), sleep(500).then(() => "timeout")])).resolves.toBeUndefined();
    });

    it("times out a running send at thirty minutes from admission", async () => {
        vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
        let now = 1000;
        const { jobs, create, run } = setup({ now: () => now });
        const finished = run(aborted);
        const jobId = create();
        jobs.startGc();
        now += 30 * 60_000 - 1;
        await vi.advanceTimersByTimeAsync(30_000);
        expect(jobs.status(jobId, "tab")?.state).toBe("running");
        now++;
        await vi.advanceTimersByTimeAsync(30_000);
        expect(jobs.status(jobId, "tab")?.terminal).toMatchObject({ type: "error", reason: "timeout" });
        await finished;
    });

    it("lets the first abort decide the outcome and fixes one deadline per job, after which a runner that ignores its signal is ended for it", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        const { jobs, create, run, owner, revision } = setup();
        // A synchronous abort listener that reports success: the outcome is still the abort.
        const sync = run(async (job) => {
            job.write(() => ({ chats: [group(revision(), [begin("r", "g1"), checkpoint("r", "g1", 1, "one")])] }));
            job.signal.addEventListener("abort", () =>
                job.emit({ type: "done", revision: revision(), messageId: "r" }),
            );
            await aborted(job);
        });
        const first = create();
        await vi.advanceTimersByTimeAsync(0);
        expect(jobs.status(first, "tab")?.state).toBe("running");
        expect(jobs.abort(first, "tab")).toBe(true);
        await sync;
        expect(jobs.status(first, "tab")).toMatchObject({
            state: "ended",
            terminal: { type: "error", reason: "aborted", status: 499 },
        });
        expect(owner("r")).toBeNull();
        expect(vi.getTimerCount()).toBe(0);
        expect(jobs.abort(first, "tab")).toBe(false);

        // A runner that reports done after the abort fired (asynchronously): still the abort.
        const later = run(async (job) => {
            await aborted(job);
            job.emit({ type: "done", revision: revision() });
        });
        const second = create();
        await vi.advanceTimersByTimeAsync(0);
        jobs.abort(second, "tab");
        await later;
        expect(jobs.status(second, "tab")?.terminal).toMatchObject({ type: "error", reason: "aborted" });

        // A runner that ignores its signal: ended exactly at the grace deadline, measured from the
        // first abort; a later abort does not extend it; its late capabilities throw and its
        // rejection is handled.
        let stubborn!: RunningJob;
        const unhandled = vi.fn();
        process.on("unhandledRejection", unhandled);
        const abandoned = run(async (job) => {
            stubborn = job;
            job.write(() => ({ chats: [group(revision(), [begin("r", "g3"), checkpoint("r", "g3", 1, "three")])] }));
            await new Promise<void>((resolve) => setTimeout(resolve, JOB_ABORT_GRACE_MS * 3));
            // Far past the deadline: the job is gone.
            job.write(() => ({ chats: [group(revision(), [checkpoint("r", "g3", 2, "late", true)])] }));
        }).catch((error: unknown) => error);
        const third = create();
        await vi.advanceTimersByTimeAsync(0);
        expect(jobs.abort(third, "tab")).toBe(true);
        await vi.advanceTimersByTimeAsync(JOB_ABORT_GRACE_MS - 1);
        expect(jobs.status(third, "tab")?.state).toBe("running");
        expect(jobs.abort(third, "tab")).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        expect(jobs.status(third, "tab")).toMatchObject({
            state: "ended",
            terminal: { type: "error", reason: "aborted", status: 499 },
        });
        expect(owner("r")).toBeNull();
        expect(vi.getTimerCount()).toBe(1); // the abandoned runner's own sleep
        expect(() => stubborn.emit({ type: "progress", payload: 1 })).toThrow(GenerationJobEndedError);
        await vi.advanceTimersByTimeAsync(JOB_ABORT_GRACE_MS * 3);
        expect(await abandoned).toBeInstanceOf(GenerationJobEndedError);
        await vi.advanceTimersByTimeAsync(0);
        expect(unhandled).not.toHaveBeenCalled();
        process.off("unhandledRejection", unhandled);
    });
});

describe("the failure fields of the error terminal", () => {
    const REQUEST = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";

    it("markFailure fills only the fields the error does not hold yet (the nearest site wins), ignores null, undefined, and a primitive; failureOf copies; a GenerationRunnerError holds its own", () => {
        const foreign = new Error("x");
        expect(markFailure(foreign, { stage: "request", requestId: REQUEST })).toBe(foreign);
        expect(failureOf(foreign)).toEqual({ stage: "request", requestId: REQUEST });
        markFailure(foreign, { stage: "script", requestId: "other", providerCode: "rate_limit_exceeded" });
        expect(failureOf(foreign)).toEqual({
            stage: "request",
            requestId: REQUEST,
            providerCode: "rate_limit_exceeded",
        });
        // A copy: changing it changes nothing.
        failureOf(foreign).stage = "tail";
        expect(failureOf(foreign).stage).toBe("request");
        const blank = new Error("y");
        markFailure(blank, { stage: undefined, requestId: null as never, providerCode: null });
        expect(failureOf(blank)).toEqual({});
        markFailure(blank, { stage: "persist" });
        expect(failureOf(blank)).toEqual({ stage: "persist" });
        expect(markFailure("text", { stage: "script" })).toBe("text");
        expect(failureOf("text")).toEqual({});
        expect(failureOf(null)).toEqual({});
        expect(failureOf(undefined)).toEqual({});
        const own = new GenerationRunnerError(500, "m", { stage: "tail", providerCode: null });
        expect(own.failure).toEqual({ stage: "tail" });
        markFailure(own, { stage: "setup", requestId: REQUEST });
        expect(own.failure).toEqual({ stage: "tail", requestId: REQUEST });
        expect(failureOf(own)).toEqual({ stage: "tail", requestId: REQUEST });
        // A replacement error takes the original's fields through failureOf.
        const replacement = new GenerationRunnerError(500, "wrapped", failureOf(own));
        expect(replacement.failure).toEqual({ stage: "tail", requestId: REQUEST });
    });

    it("copies the checked fields of a runner's failure to the terminal and logs one content-free `generation.failed` line; a value outside its pattern or list is left out", async () => {
        const { jobs, create, run, ended } = setup();
        const log = vi.spyOn(console, "error").mockImplementation(() => {});
        cleanups.push(() => log.mockRestore());
        const cases: [() => never, Record<string, unknown>, (jobId: string) => string][] = [
            [
                () => {
                    throw new GenerationRunnerError(502, "Upstream broke: private text", {
                        stage: "request",
                        requestId: REQUEST,
                        providerCode: "rate_limit_exceeded",
                    });
                },
                { status: 502, stage: "request", requestId: REQUEST, providerCode: "rate_limit_exceeded" },
                (jobId) =>
                    `[Generation] failed job=${jobId} request=${REQUEST} kind=send stage=request reason=failed status=502 providerCode=rate_limit_exceeded`,
            ],
            [
                () => {
                    // A foreign error marked at a site: its fields reach the terminal too.
                    throw markFailure(new Error("plain"), { stage: "persist" });
                },
                { status: 500, stage: "persist" },
                (jobId) => `[Generation] failed job=${jobId} kind=send stage=persist reason=failed status=500`,
            ],
            [
                () => {
                    throw new GenerationRunnerError(500, "bad fields", {
                        stage: "parsing" as never,
                        requestId: "Private Character",
                        providerCode: "rate limit exceeded",
                    });
                },
                { status: 500 },
                (jobId) => `[Generation] failed job=${jobId} kind=send reason=failed status=500`,
            ],
        ];
        for (const [fn, expected, line] of cases) {
            log.mockClear();
            const outcome = run(async () => fn()).catch(() => {});
            const jobId = create();
            await outcome;
            await ended(jobId);
            const terminal = jobs.status(jobId, "tab")!.terminal as Record<string, unknown>;
            expect(terminal).toMatchObject({ type: "error", reason: "failed", ...expected });
            for (const field of ["stage", "requestId", "providerCode"]) {
                if (!(field in expected)) {
                    expect(field in terminal).toBe(false);
                }
            }
            const lines = log.mock.calls.map((call) => call[0]).filter((text) => typeof text === "string");
            expect(lines).toEqual([line(jobId)]);
            expect(lines[0]).not.toContain("private");
            expect(lines[0]).not.toContain("Private");
        }
    });

    it("a failed job write (a conflict) is marked `persist` for the runner, which carries it to the terminal; an aborted job has no fields and no failed line", async () => {
        const { jobs, create, run, ended, store } = setup();
        const log = vi.spyOn(console, "error").mockImplementation(() => {});
        cleanups.push(() => log.mockRestore());
        log.mockClear();
        const outcome = run(async (job) => {
            // A resource write at a stale revision conflicts (a chat op by message id would still apply).
            const stale = store.get(characters, "c")!.revision;
            const changed = { chaId: "c", name: "Changed" };
            store.applyChanges({ ops: [{ kind: characters, id: "c", baseRevision: stale, data: changed }] });
            try {
                job.write(() => ({
                    ops: [{ kind: characters, id: "c", baseRevision: stale, data: { chaId: "c", name: "Late" } }],
                }));
            } catch (error) {
                expect(error).toBeInstanceOf(JobWriteConflictError);
                expect(failureOf(error)).toEqual({ stage: "persist" });
                // The runner's conversion keeps the stage.
                throw new GenerationRunnerError(409, "The send's write conflicted with another change", {
                    ...failureOf(error),
                    stage: "persist",
                });
            }
            throw new Error("the stale write applied");
        }).catch(() => {});
        const jobId = create();
        await outcome;
        await ended(jobId);
        expect(jobs.status(jobId, "tab")!.terminal).toMatchObject({ type: "error", status: 409, stage: "persist" });
        expect(log.mock.calls.map((call) => call[0])).toEqual([
            `[Generation] failed job=${jobId} kind=send stage=persist reason=failed status=409`,
        ]);

        log.mockClear();
        const abortedRun = run(async (job) => {
            await aborted(job);
            throw markFailure(new Error("stopped"), { stage: "request", requestId: REQUEST });
        }).catch(() => {});
        const abortedId = create();
        expect(jobs.abort(abortedId, "tab")).toBe(true);
        await abortedRun;
        await ended(abortedId);
        const terminal = jobs.status(abortedId, "tab")!.terminal as Record<string, unknown>;
        expect(terminal).toMatchObject({ type: "error", reason: "aborted" });
        expect("stage" in terminal || "requestId" in terminal).toBe(false);
        expect(log.mock.calls.filter((call) => String(call[0]).includes("failed"))).toEqual([]);
    });
});

describe("maintenance and shutdown", () => {
    it("aborts the jobs while writes stay open, so the abort checkpoint lands before the replacement and in the safety snapshot", async () => {
        const { jobs, store, snapshots, create, run, text, revision, context } = setup();
        const outcome = run(async (job) => {
            job.write(() => ({ chats: [group(revision(), [begin("r", "g1"), checkpoint("r", "g1", 1, "partial")])] }));
            await aborted(job);
            // The abort path persists the text so far: the gate is still open here.
            const applied = job.write(() => ({
                chats: [group(revision(), [checkpoint("r", "g1", 2, "partial final", true)])],
            }));
            return {
                outcome: applied.chats[0].checkpoints,
                gateActive: snapshots.gate.active,
                reason: job.signal.reason,
            };
        });
        const jobId = create();
        await waitFor(() => text("r") === "partial");
        const inside = await snapshots.withMaintenance(async ({ snapshot }) => {
            const safety = await snapshot();
            return {
                safety,
                state: jobs.status(jobId, "tab")?.state,
                terminal: jobs.status(jobId, "tab")?.terminal,
                text: text("r"),
                gateActive: snapshots.gate.active,
                create: jobs.create({ kind: "send", context: context(), clientId: "tab" }, store.epoch()),
            };
        });
        expect(await outcome).toEqual({ outcome: ["applied"], gateActive: false, reason: "maintenance" });
        expect(inside).toMatchObject({
            state: "ended",
            terminal: { type: "error", reason: "maintenance", status: 503 },
            text: "partial final",
            gateActive: true,
            create: { ok: false, status: 503 },
        });
        const rows = store.readSnapshot(path.join(snapshots.resolve(inside.safety.id)!)).messages;
        expect(rows.find((row) => row.id === "r")).toMatchObject({ data: expect.stringContaining("partial final") });
        // Admission reopens once the maintenance ends.
        expect(jobs.create({ kind: "send", context: context(), clientId: "tab" }, store.epoch()).ok).toBe(true);
    });

    it("beginShutdown aborts every job with shutdown and refuses new ones; drain resolves at their end; dispose follows", async () => {
        const { jobs, store, create, run, context, text, revision } = setup();
        const outcome = run(async (job) => {
            job.write(() => ({ chats: [group(revision(), [begin("r", "g1"), checkpoint("r", "g1", 1, "so far")])] }));
            await aborted(job);
            job.write(() => ({ chats: [group(revision(), [checkpoint("r", "g1", 2, "so far", true)])] }));
        });
        const jobId = create();
        await waitFor(() => text("r") === "so far");
        jobs.beginShutdown();
        expect(jobs.create({ kind: "send", context: context(), clientId: "tab" }, store.epoch())).toMatchObject({
            ok: false,
            status: 503,
        });
        await outcome;
        await expect(Promise.race([jobs.drain(), sleep(1000).then(() => "timeout")])).resolves.toBeUndefined();
        expect(jobs.status(jobId, "tab")).toMatchObject({
            state: "ended",
            terminal: { type: "error", reason: "shutdown", status: 503 },
        });
        jobs.dispose();
    });
});

describe("the memory stop control", () => {
    it("records the owner's stop for the registered run only (idempotent), refuses another epoch, client, run, or no run, and ends with the job", async () => {
        const { jobs, store, create, run, ended, revision } = setup();
        const outcome = run(async (job) => {
            const epoch = store.epoch();
            const stop = (clientId: string, runId: string, at = epoch) =>
                jobs.requestMemoryStop(job.id, clientId, runId, at);
            expect(stop("tab", "run-1", "other-epoch")).toEqual({
                ok: false,
                status: 412,
                body: { error: "EpochMismatch", epoch },
            });
            expect(stop("other", "run-1")).toEqual({ ok: false, status: 404, body: { error: "Generation not found" } });
            expect(jobs.requestMemoryStop("nope", "tab", "run-1", epoch)).toMatchObject({ ok: false, status: 404 });
            expect(stop("tab", "run-1")).toEqual({ ok: false, status: 409, body: { error: "noMemoryRun" } });

            const first = job.registerMemoryControl!("run-1");
            expect(first.stopRequested()).toBe(false);
            expect(stop("tab", "run-2")).toEqual({ ok: false, status: 409, body: { error: "otherMemoryRun" } });
            expect(first.stopRequested()).toBe(false);
            expect(stop("tab", "run-1")).toEqual({ ok: true });
            expect(stop("tab", "run-1")).toEqual({ ok: true });
            expect(first.stopRequested()).toBe(true);

            // A later run replaces the registration; the earlier control's release leaves it alone.
            const second = job.registerMemoryControl!("run-2");
            first.release();
            expect(stop("tab", "run-1")).toEqual({ ok: false, status: 409, body: { error: "otherMemoryRun" } });
            expect(second.stopRequested()).toBe(false);
            expect(stop("tab", "run-2")).toEqual({ ok: true });
            expect(second.stopRequested()).toBe(true);
            second.release();
            expect(stop("tab", "run-2")).toEqual({ ok: false, status: 409, body: { error: "noMemoryRun" } });

            const third = job.registerMemoryControl!("run-3");
            job.emit({ type: "done", revision: revision() });
            // Ended: the registration is gone, a new one is refused, a late release is harmless.
            expect(stop("tab", "run-3")).toEqual({ ok: false, status: 409, body: { error: "jobEnded" } });
            expect(() => job.registerMemoryControl!("run-4")).toThrow(GenerationJobEndedError);
            expect(() => third.release()).not.toThrow();
            expect(third.stopRequested()).toBe(false);
        });
        const jobId = create();
        await outcome;
        await ended(jobId);
        expect(jobs.requestMemoryStop(jobId, "tab", "run-3", store.epoch())).toEqual({
            ok: false,
            status: 409,
            body: { error: "jobEnded" },
        });
    });
});

describe("the kept outcome of a collected job", () => {
    /** The GC's own interval (`JOB_GC_INTERVAL_MS`), after which an ended job past its grace is collected. */
    const GC_TICK_MS = 30_000;
    /** Only the clock the registry reads and the GC's interval are faked: `ended` and `drain` keep their real timers. */
    const fakeClock = () => vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    /** Runs the clock to the GC tick 60 s after the ended jobs' end (the clock stands still otherwise): they are collected. */
    const collect = () => vi.advanceTimersByTimeAsync(JOB_DONE_GRACE_MS);
    /** Lets `job` run as a command job of chat `k` and returns the job's id once the runner is done. */
    const endJob = async (
        s: ReturnType<typeof setup>,
        body: (job: RunningJob) => void,
        kind: "send" | "command" = "command",
    ) => {
        const outcome = s.run(async (job) => body(job));
        const jobId = s.create("", kind);
        await outcome;
        await s.ended(jobId);
        return jobId;
    };

    it("answers a collected job's outcome as `ended` and `kept` to its owner only, without the preview result, and refuses an attach to it", async () => {
        fakeClock();
        const s = setup();
        const { jobs, store, revision, follow } = s;
        jobs.startGc();
        const jobId = await endJob(s, (job) =>
            job.emit({
                type: "done",
                revision: revision(),
                messageId: "r",
                result: { assembled: "x".repeat(10_000) },
            }),
        );
        // Still live inside the grace: the whole terminal, not kept.
        expect(jobs.status(jobId, "tab")).toMatchObject({
            state: "ended",
            terminal: { type: "done", result: { assembled: expect.any(String) } },
        });
        expect(jobs.status(jobId, "tab")?.kept).toBeUndefined();
        await vi.advanceTimersByTimeAsync(GC_TICK_MS);
        expect(jobs.status(jobId, "tab")?.kept).toBeUndefined();
        await collect();
        expect(jobs.status(jobId, "tab")).toEqual({
            jobId,
            kind: "command",
            characterId: "c",
            chatId: "k",
            epoch: store.epoch(),
            state: "ended",
            terminal: {
                type: "done",
                epoch: store.epoch(),
                revision: revision(),
                messageId: "r",
            },
            kept: true,
        });
        expect(jobs.status(jobId, "other")).toBeNull();
        expect(jobs.abort(jobId, "tab")).toBeNull();
        // The job is gone: its socket is refused as for an unknown job.
        await expect(follow(jobId)).rejects.toThrow();
    });

    it("trims a kept terminal's error message to 4 KiB at a code point boundary", async () => {
        fakeClock();
        const s = setup();
        const { jobs } = s;
        jobs.startGc();
        // 4095 one-byte characters, then a three-byte one that the 4096-byte limit cuts through.
        const message = "x".repeat(MAX_KEPT_MESSAGE_BYTES - 1) + "\u20ac" + "z".repeat(10);
        const longError = await endJob(s, (job) => job.emit({ type: "error", message, status: 500, reason: "failed" }));
        await collect();
        const kept = jobs.status(longError, "tab")?.terminal;
        expect(kept).toMatchObject({ type: "error", status: 500, reason: "failed" });
        const cut = (kept as { message: string }).message;
        expect(cut).toBe("x".repeat(MAX_KEPT_MESSAGE_BYTES - 1));
        expect(Buffer.byteLength(cut)).toBeLessThanOrEqual(MAX_KEPT_MESSAGE_BYTES);
    });

    it("keeps at most 500 outcomes, the oldest out first, and drops each one 24 h after it was kept", async () => {
        fakeClock();
        const s = setup();
        const { jobs, revision } = s;
        jobs.startGc();
        const ids: string[] = [];
        for (let n = 0; n <= MAX_KEPT_OUTCOMES; n++) {
            const outcome = s.run(async (job) => job.emit({ type: "done", revision: revision() }));
            ids.push(s.create());
            await outcome;
            await jobs.drain();
        }
        await collect();
        const keptAt = Date.now();
        expect(jobs.status(ids[0], "tab")).toBeNull();
        expect(jobs.status(ids[1], "tab")).toMatchObject({ state: "ended", kept: true });
        expect(jobs.status(ids[MAX_KEPT_OUTCOMES], "tab")).toMatchObject({ state: "ended", kept: true });
        // Kept at the GC tick that collected them: readable until 24 h after it.
        vi.setSystemTime(keptAt + KEPT_OUTCOME_MS - 1);
        expect(jobs.status(ids[1], "tab")).toMatchObject({ kept: true });
        vi.setSystemTime(keptAt + KEPT_OUTCOME_MS);
        expect(jobs.status(ids[1], "tab")).toBeNull();
        expect(jobs.status(ids[MAX_KEPT_OUTCOMES], "tab")).toBeNull();
    });

    it("clears every kept outcome when the epoch changes, and keeps none for a job of the old epoch collected after that", async () => {
        fakeClock();
        const s = setup();
        const { jobs, store, dir, revision } = s;
        jobs.startGc();
        const before = await endJob(s, (job) => job.emit({ type: "done", revision: revision() }));
        await collect();
        expect(jobs.status(before, "tab")).toMatchObject({ kept: true });
        // Ended, still inside its grace when the data is replaced.
        const during = await endJob(s, (job) => job.emit({ type: "done", revision: revision() }));
        const snapshot = path.join(dir, "snapshot.sqlite");
        await store.backupTo(snapshot);
        const oldEpoch = store.epoch();
        await installSnapshot(store, snapshot, kinds);
        expect(store.epoch()).not.toBe(oldEpoch);
        expect(jobs.status(before, "tab")).toBeNull();
        expect(jobs.status(during, "tab")).toMatchObject({ state: "ended", epoch: oldEpoch });
        await collect();
        expect(jobs.status(during, "tab")).toBeNull();
    });
});
