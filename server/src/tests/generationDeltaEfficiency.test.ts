// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { ChatOp } from "../../../shared/chats.ts";
import { NO_GENERATION_HOOKS, type GenerationEvent } from "../../../shared/jobs.ts";
import { textHash } from "../../../shared/textHash.ts";
import { ResourceBatchConflictError, ResourceValidationError } from "../data/resourceStore.ts";
import type { RunningJob } from "../jobs/generationJobs.ts";
import { begin, characters, checkpoint, group, setup, withResolvers } from "./generationJobsHarness.ts";

// Wire-payload efficiency and targeted delivery for generation sockets, revision replay,
// named summary reads, and targeted lore/text chat operations.

const chats = (events: GenerationEvent[]) =>
    events.filter((event) => event.type === "chatPatch" || (event.type === "resource" && event.kind === "chats"));

async function liveJob(preferred = false) {
    const h = setup({ feed: true });
    const started = withResolvers<RunningJob>();
    const finish = withResolvers<void>();
    h.run(async (job) => {
        started.resolve(job);
        await finish.promise;
    });
    const created = h.jobs.create(
        {
            kind: "send",
            context: h.context(),
            clientId: "tab",
            hooks: { ...NO_GENERATION_HOOKS, scripts: ["editoutput"] },
            ...(preferred ? { handoff: "prefer" as const } : {}),
        },
        h.store.epoch(),
    );
    if (!created.ok) throw new Error(`create: ${created.status}`);
    const jobId = created.jobId;
    const job = await started.promise;
    const take = async (clientId = "worker", query = "") => {
        const takeover = h.jobs.takeover(jobId, { clientId }, h.store.epoch());
        if (!takeover.ok) throw new Error(`takeover: ${takeover.status}`);
        return h.follow(jobId, clientId, `&ticket=${encodeURIComponent(takeover.body.ticket)}${query}`);
    };
    return { ...h, jobId, job, finish, take };
}

describe("generation socket delta payloads and targeted recovery", () => {
    it("emits O(delta) metaFields on a single-key metadata write while keeping whole meta for legacy sockets", async () => {
        const h = setup({ feed: true });
        // Populate 100 memos (~5 KiB each => ~500 KiB metadata) before starting the job.
        const memos: Record<string, { text: string; messageIds: string[]; createdAt: number; updatedAt: number }> = {};
        const body = "m".repeat(5000);
        for (let i = 0; i < 100; i++) {
            memos[`memo-${i}`] = { text: body, messageIds: [], createdAt: i + 1, updatedAt: i + 1 };
        }
        h.store.applyChanges({
            chats: [group(h.revision(), [{ op: "meta", set: { memos, scriptstate: { keep: "same" } } }])],
        });

        const started = withResolvers<RunningJob>();
        const finish = withResolvers<void>();
        h.run(async (job) => {
            started.resolve(job);
            await finish.promise;
        });
        const created = h.jobs.create(
            { kind: "send", context: h.context(), clientId: "tab", handoff: "prefer" },
            h.store.epoch(),
        );
        if (!created.ok) throw new Error(`create: ${created.status}`);
        const jobId = created.jobId;
        const job = await started.promise;

        // Creator `tab` stays attached as legacy viewer (no meta=fields); `worker` takes over with meta=fields.
        const legacyViewer = await h.follow(jobId, "tab", "&hydration=patch");
        await legacyViewer.fence();
        const takeover = h.jobs.takeover(jobId, { clientId: "worker" }, h.store.epoch());
        if (!takeover.ok) throw new Error(`takeover: ${takeover.status}`);
        const deltaOwner = await h.follow(
            jobId,
            "worker",
            `&ticket=${encodeURIComponent(takeover.body.ticket)}&hydration=patch&meta=fields`,
        );
        await deltaOwner.fence();
        await legacyViewer.fence();
        deltaOwner.events.length = deltaOwner.frames.length = 0;
        legacyViewer.events.length = legacyViewer.frames.length = 0;

        job.write(() => ({
            chats: [group(h.revision(), [{ op: "meta", merge: { scriptstate: { active: "changed" } } }])],
        }));
        job.emitRecords({ chats: [{ characterId: "c", id: "k" }] });
        await deltaOwner.fence();
        await legacyViewer.fence();

        expect(deltaOwner.frames).toHaveLength(1);
        expect(legacyViewer.frames).toHaveLength(1);
        const deltaBytes = Buffer.byteLength(deltaOwner.frames[0], "utf8");
        const legacyBytes = Buffer.byteLength(legacyViewer.frames[0], "utf8");
        expect(deltaBytes).toBeLessThan(2048);
        expect(legacyBytes).toBeGreaterThan(500_000);
        expect(deltaOwner.events[0]).toMatchObject({
            type: "chatPatch",
            metaFields: {
                set: {},
                remove: [],
                merge: { scriptstate: { active: "changed" } },
            },
        });
        expect(deltaOwner.events[0]).not.toHaveProperty("meta");
        expect(legacyViewer.events[0]).toMatchObject({
            type: "chatPatch",
            meta: expect.objectContaining({
                scriptstate: { keep: "same", active: "changed" },
            }),
        });
        expect(legacyViewer.events[0]).not.toHaveProperty("metaFields");
        finish.resolve();
        await h.ended(jobId);
    });

    it("targets resync, resyncReply, and attach recovery to the requesting socket without broadcasting to other followers", async () => {
        const h = await liveJob(true);
        const viewer = await h.follow(h.jobId, "tab", "&hydration=patch&meta=fields&rows=streamed");
        await viewer.fence();
        const owner = await h.take("worker", "&hydration=patch&meta=fields&rows=streamed");
        await owner.fence();
        await viewer.fence();

        h.job.write(() => ({ chats: [group(h.revision(), [begin("r", "g1")])] }));
        h.job.emit({
            type: "accepted",
            jobId: h.jobId,
            messageId: "r",
            generationId: "g1",
            revision: h.revision(),
            text: "hello",
            seq: 0,
        });
        h.job.emit({ type: "chunk", messageId: "r", generationId: "g1", seq: 1, text: "hello world" });
        await owner.fence();
        await viewer.fence();
        owner.events.length = viewer.events.length = 0;

        // Viewer resync must reach ONLY the viewer, never the owner.
        viewer.ws.send(JSON.stringify({ type: "resync" }));
        await viewer.fence();
        await owner.fence();
        expect(viewer.events.map((event) => event.type)).toEqual(["resource", "accepted"]);
        expect(owner.events).toEqual([]);

        // Viewer reply-only resync must reach ONLY the viewer, never the owner.
        viewer.events.length = 0;
        viewer.ws.send(JSON.stringify({ type: "resyncReply" }));
        await viewer.fence();
        await owner.fence();
        expect(viewer.events.map((event) => event.type)).toEqual(["accepted"]);
        expect(owner.events).toEqual([]);

        // Subsequent broadcast still applies cleanly to both owner and viewer.
        viewer.events.length = owner.events.length = 0;
        h.job.write(() => ({
            chats: [group(h.revision(), [checkpoint("r", "g1", 1, "hello world", true)])],
        }));
        h.job.emitRecords({ chats: [{ characterId: "c", id: "k" }] });
        await owner.fence();
        await viewer.fence();
        expect(chats(owner.events)).toHaveLength(1);
        expect(chats(viewer.events)).toHaveLength(1);

        // Ended attach carrying the matching held chatRevision skips the whole-chat snapshot.
        const finalRevision = h.revision();
        h.finish.resolve();
        h.job.emit({ type: "done", revision: finalRevision, messageId: "r" });
        await h.ended(h.jobId);
        const late = await h.follow(
            h.jobId,
            "tab",
            `&attach=1&role=viewer&chatRevision=${encodeURIComponent(finalRevision)}`,
        );
        await late.fence();
        expect(chats(late.events)).toEqual([]);
        expect(late.events.some((event) => event.type === "done")).toBe(true);
    });

    it("omits unchanged retained reroll candidates from viewer checkpoint resends when rows=streamed is negotiated", async () => {
        const h = setup({ feed: true });
        const retainedCandidates = Array.from({ length: 8 }, (_, index) => ({
            id: `cand-${index}`,
            data: `candidate-body-${index}-` + "x".repeat(5000),
            createdAt: index + 1,
        }));
        h.store.applyChanges({
            chats: [
                group(h.revision(), [
                    {
                        op: "patchMessage",
                        id: "r",
                        set: {
                            candidates: retainedCandidates,
                            candidatesRevision: 1,
                        },
                    },
                ]),
            ],
        });
        const started = withResolvers<RunningJob>();
        const finish = withResolvers<void>();
        h.run(async (job) => {
            started.resolve(job);
            await finish.promise;
        });
        const created = h.jobs.create(
            { kind: "send", context: h.context(), clientId: "tab", handoff: "prefer" },
            h.store.epoch(),
        );
        if (!created.ok) throw new Error(`create: ${created.status}`);
        const jobId = created.jobId;
        const job = await started.promise;

        const viewerStreamed = await h.follow(jobId, "tab", "&hydration=patch&rows=streamed");
        await viewerStreamed.fence();
        const takeover = h.jobs.takeover(jobId, { clientId: "worker" }, h.store.epoch());
        if (!takeover.ok) throw new Error(`takeover: ${takeover.status}`);
        // Owner does NOT negotiate rows=streamed so we verify viewer-specific streamed row projection independently.
        const ownerLegacy = await h.follow(
            jobId,
            "worker",
            `&ticket=${encodeURIComponent(takeover.body.ticket)}&hydration=patch`,
        );
        await ownerLegacy.fence();
        await viewerStreamed.fence();

        job.write(() => ({ chats: [group(h.revision(), [begin("r", "g1")])] }));
        job.emit({
            type: "accepted",
            jobId,
            messageId: "r",
            generationId: "g1",
            revision: h.revision(),
            text: "",
            seq: 0,
        });
        await viewerStreamed.fence();
        await ownerLegacy.fence();
        viewerStreamed.events.length = viewerStreamed.frames.length = 0;
        ownerLegacy.events.length = ownerLegacy.frames.length = 0;

        const text = "streaming reroll checkpoint";
        job.emit({ type: "chunk", messageId: "r", generationId: "g1", seq: 1, text });
        job.write(() => ({ chats: [group(h.revision(), [checkpoint("r", "g1", 1, text)])] }), {
            covers: [{ messageId: "r", generationId: "g1", seq: 1, raw: true }],
        });
        job.emitRecords({ chats: [{ characterId: "c", id: "k" }] });
        await viewerStreamed.fence();
        await ownerLegacy.fence();

        const streamedFrame = viewerStreamed.frames.find((frame) => JSON.parse(frame).type === "chatPatch")!;
        const legacyFrame = ownerLegacy.frames.find((frame) => JSON.parse(frame).type === "chatPatch")!;
        expect(Buffer.byteLength(streamedFrame, "utf8")).toBeLessThan(1024);
        expect(Buffer.byteLength(legacyFrame, "utf8")).toBeGreaterThan(40_000);
        expect(JSON.parse(streamedFrame)).toMatchObject({
            type: "chatPatch",
            messages: [{ after: "u", id: "r", streamed: { generationId: "g1", seq: 1 } }],
        });
        finish.resolve();
        await h.ended(jobId);
    });

    it("skips resending unchanged tracked non-job-chat records on callback barriers for records=receipt sockets", async () => {
        const h = await liveJob();
        const bigDesc = "d".repeat(50_000);
        const charRev = h.store.get(characters, "c")!.revision;
        const updated = h.store.put(characters, "c", { chaId: "c", name: "C", desc: bigDesc }, charRev);

        const receiptOwner = await h.follow(h.jobId, "tab", "&hydration=patch&records=receipt");
        await receiptOwner.fence();
        receiptOwner.events.length = 0;

        h.job.emitRecords({ refs: [{ kind: "characters", id: "c" }] });
        await receiptOwner.fence();
        expect(
            receiptOwner.events.filter((event) => event.type === "resource" && event.kind === "characters"),
        ).toHaveLength(1);
        receiptOwner.events.length = 0;

        // Two callback barriers without further changes to character `c` must send 0 character bodies
        // while still naming `c`'s revision in the callback receipts.
        for (let i = 0; i < 2; i++) {
            const pending = h.job.channel.callback("editoutput", { text: `pass-${i}` });
            await receiptOwner.until((events) => events.some((event) => event.type === "callback"));
            const cb = receiptOwner.events.find((event) => event.type === "callback") as Extract<
                GenerationEvent,
                { type: "callback" }
            >;
            expect(
                receiptOwner.events.filter((event) => event.type === "resource" && event.kind === "characters"),
            ).toHaveLength(0);
            expect(cb.revisions).toEqual(
                expect.arrayContaining([{ kind: "characters", id: "c", revision: updated.revision }]),
            );
            receiptOwner.ws.send(JSON.stringify({ type: "answer", id: cb.id, outcome: "answered", value: "ok" }));
            await pending;
            receiptOwner.events.length = 0;
        }
        h.finish.resolve();
        await h.ended(h.jobId);
    });
});

describe("revision replay deltas, named chat summaries, and targeted lore/text chat ops", () => {
    it("retains exact-base payloads on single-write replay, drops stale bases on multi-write replay, and reads named chat summaries", () => {
        const h = setup({ feed: true });
        const beforeCursor = h.store.cursor();
        const rev1 = h.revision();
        h.store.applyChanges({
            chats: [group(rev1, [{ op: "meta", set: { note: "first note" } }])],
        });
        const afterOne = h.store.cursor();
        const single = h.store.listChanges(beforeCursor, afterOne, h.store.epoch());
        expect(single.changes?.chats).toHaveLength(1);
        expect(single.changes?.chats[0]).toMatchObject({
            characterId: "c",
            id: "k",
            revision: h.revision(),
            patch: expect.objectContaining({ baseRevision: rev1 }),
        });

        // A second write to the same chat makes a replay across both writes drop base-dependent patches.
        h.store.applyChanges({
            chats: [group(h.revision(), [{ op: "meta", set: { name: "Renamed K" } }])],
        });
        const afterTwo = h.store.cursor();
        const combined = h.store.listChanges(beforeCursor, afterTwo, h.store.epoch());
        expect(combined.changes?.chats).toHaveLength(1);
        expect(combined.changes?.chats[0].patch).toBeUndefined();
        expect(combined.changes?.chats[0].delta).toBeUndefined();
        expect(combined.changes?.chats[0].summary).toMatchObject({
            characterId: "c",
            id: "k",
            name: "Renamed K",
            revision: h.revision(),
        });

        // Named summary read returns only the requested chat summary and null revision for missing chats.
        const named = h.store.readRefs([], {
            chatSummaries: [
                { characterId: "c", id: "k" },
                { characterId: "c", id: "missing" },
            ],
        });
        expect(named.chatSummaries).toEqual([
            expect.objectContaining({ characterId: "c", id: "k", name: "Renamed K", revision: h.revision() }),
            { characterId: "c", id: "missing", revision: null },
        ]);
    });

    it("applies guarded patchText and patchLore ops and rejects stale hashes, invalid spans, or concurrent lore changes", () => {
        const h = setup({ feed: true });
        const initialText = "prefix-" + "a".repeat(500) + "-suffix";
        const initialLore = [
            {
                id: "l1",
                key: "alpha",
                comment: "A",
                content: "body-1",
                insertorder: 100,
                alwaysActive: false,
                secondkey: "",
                selective: false,
                mode: "normal",
            },
            {
                id: "l2",
                key: "beta",
                comment: "B",
                content: "body-2",
                insertorder: 100,
                alwaysActive: false,
                secondkey: "",
                selective: false,
                mode: "normal",
            },
        ];
        h.store.applyChanges({
            chats: [
                group(h.revision(), [
                    { op: "setText", id: "u", text: initialText },
                    { op: "meta", set: { localLore: initialLore } },
                ]),
            ],
        });

        // Valid patchText splices cleanly.
        const revAfterSeed = h.revision();
        h.store.applyChanges({
            chats: [
                group(revAfterSeed, [
                    {
                        op: "patchText",
                        id: "u",
                        start: 7,
                        deleteCount: 3,
                        insert: "XYZ",
                        baseLength: initialText.length,
                        baseHash: textHash(initialText),
                    },
                ]),
            ],
        });
        expect(h.text("u")).toBe("prefix-XYZ" + "a".repeat(497) + "-suffix");

        // Stale baseHash conflicts cleanly (409).
        expect(() =>
            h.store.applyChanges({
                chats: [
                    group(h.revision(), [
                        {
                            op: "patchText",
                            id: "u",
                            start: 0,
                            deleteCount: 1,
                            insert: "Q",
                            baseLength: initialText.length,
                            baseHash: textHash(initialText),
                        },
                    ]),
                ],
            }),
        ).toThrow(ResourceBatchConflictError);

        // Negative or out-of-range span fails validation (400).
        expect(() =>
            h.store.applyChanges({
                chats: [
                    group(h.revision(), [
                        {
                            op: "patchText",
                            id: "u",
                            start: -1,
                            deleteCount: 1,
                            insert: "Q",
                            baseLength: 10,
                            baseHash: textHash("0123456789"),
                        } as ChatOp,
                    ]),
                ],
            }),
        ).toThrow(ResourceValidationError);

        // Missing message reports `missing` in targets.
        const missingResult = h.store.applyChanges({
            chats: [
                group(h.revision(), [
                    {
                        op: "patchText",
                        id: "no-such-msg",
                        start: 0,
                        deleteCount: 0,
                        insert: "hi",
                        baseLength: 0,
                        baseHash: textHash(""),
                    },
                ]),
            ],
        });
        expect(missingResult.chats[0].targets).toEqual(["missing"]);

        // Valid patchLore updates only l2 while preserving l1 intact.
        h.store.applyChanges({
            chats: [
                group(h.revision(), [
                    {
                        op: "patchLore",
                        field: "localLore",
                        order: ["l2", "l1"],
                        set: { l2: { ...initialLore[1], content: "updated-body-2" } },
                    },
                ]),
            ],
        });
        const storedChat = h.store.readRefs([], { chats: [{ characterId: "c", id: "k" }] }).chats[0].data!;
        expect(
            storedChat.localLore.map((entry: { id?: string; content: string }) => [entry.id, entry.content]),
        ).toEqual([
            ["l2", "updated-body-2"],
            ["l1", "body-1"],
        ]);

        // Omitting an existing stored lore entry without naming it in `remove` conflicts (409).
        expect(() =>
            h.store.applyChanges({
                chats: [
                    group(h.revision(), [
                        {
                            op: "patchLore",
                            field: "localLore",
                            order: ["l2"],
                        },
                    ]),
                ],
            }),
        ).toThrow(ResourceBatchConflictError);
    });
});
