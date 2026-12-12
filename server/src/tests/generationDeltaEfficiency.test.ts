// @vitest-environment node
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import type { ChatOp } from "../../../shared/chats.ts";
import { NO_GENERATION_HOOKS, type GenerationEvent } from "../../../shared/jobs.ts";
import { textHash } from "../../../shared/textHash.ts";
import { ResourceBatchConflictError, ResourceValidationError } from "../data/resourceStore.ts";
import type { RunningJob } from "../jobs/generationJobs.ts";
import { begin, characters, checkpoint, cleanups, group, m, setup, withResolvers } from "./generationJobsHarness.ts";

// Wire-payload efficiency and targeted delivery for generation sockets, revision replay,
// named summary reads, and targeted lore/text chat operations.

const chats = (events: GenerationEvent[]) =>
    events.filter(
        (event) =>
            event.type === "chatPatch" ||
            event.type === "chatWindow" ||
            (event.type === "resource" && event.kind === "chats"),
    );

async function liveJob(preferred = false, seed?: (h: ReturnType<typeof setup>) => void) {
    const h = setup({ feed: true });
    seed?.(h);
    const started = withResolvers<RunningJob>();
    const finish = withResolvers<void>();
    cleanups.push(() => finish.resolve());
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
    it("reuses stored message JSON for baselines and carries a sanitized legacy row in a patch", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
        const stringify = vi.spyOn(JSON, "stringify");
        cleanups.push(() => stringify.mockRestore());
        const h = await liveJob(false, ({ store, revision, dir }) => {
            const messages = Array.from({ length: 31 }, (_, i) => m(`m${i}`, `Row ${i}`));
            store.applyChanges({ chats: [group(revision(), [{ op: "append", messages, anchor: { end: true } }])] });
            // Earlier stores may have kept a selection without any candidates.
            const db = new DatabaseSync(path.join(dir, "data", "resources.sqlite"));
            try {
                db.exec("UPDATE messages SET data = json_set(data, '$.selected', 1) WHERE id = 'r'");
            } finally {
                db.close();
            }
            stringify.mockClear();
        });
        const serialized = () =>
            stringify.mock.calls.filter(([value]) => value?.role && value?.chatId).map(([value]) => value.chatId);
        const admission = serialized();
        h.job.write(() => ({ chats: [group(h.revision(), [begin("r", "g")])] }));
        const socket = await h.follow(h.jobId);
        await socket.fence();
        const [patch] = chats(socket.events);
        if (patch?.type !== "chatPatch") throw new Error("Expected the initial patch");
        expect(patch.messages).toEqual([{ after: "u", message: m("r", "", "char") }]);
        // A foreign write forces a fresh read for the job's next patch.
        h.store.applyChanges({ chats: [group(h.revision(), [{ op: "meta", set: { note: "edited" } }])] });
        stringify.mockClear();
        h.job.emitRecords({ chats: [{ characterId: "c", id: "k" }] });
        const refresh = serialized();
        stringify.mockRestore();
        await socket.fence();
        expect(chats(socket.events)[1]).toMatchObject({
            type: "chatPatch",
            meta: { note: "edited" },
            messages: patch.messages,
        });
        expect({ admission, refresh }).toEqual({ admission: ["r"], refresh: ["r"] });
    });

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
        cleanups.push(() => finish.resolve());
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

        const parse = vi.spyOn(JSON, "parse");
        const stringify = vi.spyOn(JSON, "stringify");
        let work;
        try {
            job.write(() => ({
                chats: [group(h.revision(), [{ op: "meta", merge: { scriptstate: { active: "changed" } } }])],
            }));
            job.emitRecords({ chats: [{ characterId: "c", id: "k" }] });
            work = {
                metadataParses: parse.mock.calls.filter(([text]) => text.includes('"memo-99"')).length,
                coldSerializations: stringify.mock.calls.filter(
                    ([value]) => value?.memos?.["memo-99"] || value?.["memo-99"],
                ).length,
            };
        } finally {
            parse.mockRestore();
            stringify.mockRestore();
        }
        expect(work).toEqual({ metadataParses: 1, coldSerializations: 0 });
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

    it("diffs all metadata changes when a socket predates the last write", async () => {
        const h = await liveJob();
        const owner = await h.follow(h.jobId, "tab", "&meta=fields");
        await owner.fence();
        owner.events.length = 0;
        for (const set of [{ note: "first" }, { name: "second" }]) {
            h.job.write(() => ({ chats: [group(h.revision(), [{ op: "meta", set }])] }));
        }
        h.job.emitRecords({ chats: [{ characterId: "c", id: "k" }] });
        await owner.fence();
        expect(owner.events).toMatchObject([
            { type: "chatPatch", metaFields: { set: { note: "first", name: "second" }, remove: [] } },
        ]);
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

describe("tail generation socket coverage", () => {
    const messages = Array.from({ length: 120 }, (_, i) => m(`m${i}`, `Row ${i}`));
    const memos = { note: { text: "Private memo", createdAt: 1, updatedAt: 1 } };
    const oocLog = { q: { id: "q", segment: "s", anchorMessageId: "m119", question: "Why?", time: 1 } };
    async function tailJob() {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
        return liveJob(false, (h) => {
            h.store.applyChanges({
                chats: [
                    group(h.revision(), [
                        { op: "remove", ids: ["u", "r"] },
                        { op: "append", messages, anchor: { end: true } },
                        { op: "meta", set: { memos, oocLog } },
                    ]),
                ],
            });
        });
    }
    function window(
        h: Awaited<ReturnType<typeof tailJob>>,
        startIndex: number,
        rows = messages.slice(startIndex),
        totalMessages = messages.length,
        omittedMeta = ["memos", "oocLog"],
        streaming: unknown[] = [],
    ) {
        return expect.objectContaining({
            type: "chatWindow",
            epoch: h.store.epoch(),
            characterId: "c",
            id: "k",
            revision: h.revision(),
            data: expect.objectContaining({ message: rows }),
            startIndex,
            totalMessages,
            hasOlder: startIndex > 0,
            hasNewer: false,
            omittedMeta,
            memoCount: 1,
            oocCount: 1,
            streaming,
        });
    }
    function expectWindow(events: GenerationEvent[], expected: unknown, omitted = ["memos", "oocLog"]) {
        // Count every chat frame, so a leaked whole resource or extra patch cannot hide beside the window.
        expect(chats(events)).toEqual([expected]);
        const event = chats(events)[0];
        if (event.type !== "chatWindow") throw new Error("Expected a chatWindow");
        for (const field of omitted) expect(event.data).not.toHaveProperty(field);
    }

    it.each([
        {
            name: "mismatched revision",
            query: "&chatRevision=stale&tailFromMessageId=m30&omitMeta=memos",
            start: 30,
            omitted: ["memos"],
        },
        { name: "no revision", query: "&tailFromMessageId=%00", start: 40, omitted: ["memos", "oocLog"] },
    ])("hydrates a tail attach with $name as bounded rows and selected metadata", async ({ query, start, omitted }) => {
        const h = await tailJob();
        const socket = await h.follow(h.jobId, "tab", `&chatView=tail${query}`);
        await socket.fence();
        expectWindow(socket.events, window(h, start, messages.slice(start), 120, omitted), omitted);
        if (omitted.length === 1) expect(chats(socket.events)[0]).toMatchObject({ data: { oocLog } });

        // At the same revision the named first held row establishes coverage without another chat frame.
        const current = await h.follow(
            h.jobId,
            "tab",
            `&chatView=tail&tailFromMessageId=m100&chatRevision=${h.revision()}`,
        );
        await current.fence();
        expect(chats(current.events)).toEqual([]);
    });

    it("patches a tail attach from the admission revision after the job appends a user row", async () => {
        const h = await tailJob();
        const admissionRevision = h.revision();
        const appended = m("next-user", "Next user message");
        h.job.write(() => ({
            chats: [group(admissionRevision, [{ op: "append", messages: [appended], anchor: { end: true } }])],
        }));
        expect(h.revision()).not.toBe(admissionRevision);

        const socket = await h.follow(
            h.jobId,
            "tab",
            `&chatView=tail&tailFromMessageId=m100&chatRevision=${encodeURIComponent(admissionRevision)}`,
        );
        await socket.fence();
        const frames = chats(socket.events);
        expect(frames.map((event) => event.type)).toEqual(["chatPatch"]);
        expect(frames[0]).toMatchObject({
            baseRevision: admissionRevision,
            revision: h.revision(),
            count: messages.length + 1,
            messages: [{ after: "m119", message: appended }],
            streaming: [],
        });
        expect(frames[0]).not.toHaveProperty("data");
    });

    it("reads only windows for ended tail attaches and skips a matching anchored revision", async () => {
        const h = await tailJob();
        h.job.emit({ type: "done", revision: h.revision() });
        h.finish.resolve();
        await h.jobs.drain();
        const read = vi.spyOn(h.store, "readRefs");
        const source = vi.spyOn(h.store, "readChatSource");
        cleanups.push(() => source.mockRestore());
        cleanups.push(() => read.mockRestore());
        for (const query of ["&chatRevision=stale", `&chatRevision=${h.revision()}&tailFromMessageId=m50`]) {
            read.mockClear();
            const socket = await h.follow(h.jobId, "tab", `&chatView=tail${query}`);
            await socket.fence();
            if (query.includes("stale")) expectWindow(socket.events, window(h, 40));
            else expect(chats(socket.events)).toEqual([]);
            expect(socket.events).toContainEqual(expect.objectContaining({ type: "done" }));
            expect(source).not.toHaveBeenCalled();
            expect(read.mock.calls.flatMap(([, options]) => options?.chats ?? [])).toEqual([]);
            expect(read.mock.calls.flatMap(([, options]) => options?.chatWindows ?? [])).toContainEqual(
                expect.objectContaining({ characterId: "c", id: "k", omitMeta: ["memos", "oocLog"] }),
            );
            await socket.close();
        }
    });

    it("resyncs a tail window, reanchors it, upgrades to full, and includes an older generating row", async () => {
        const h = await tailJob();
        const socket = await h.follow(h.jobId, "tab", "&chatView=tail&tailFromMessageId=m110&omitMeta=");
        await socket.fence();
        expectWindow(socket.events, window(h, 110, messages.slice(110), 120, []), []);
        expect(chats(socket.events)[0]).toMatchObject({ data: { memos, oocLog } });
        socket.events.length = 0;
        socket.ws.send(JSON.stringify({ type: "resync" }));
        await socket.fence();
        expectWindow(socket.events, window(h, 110, messages.slice(110), 120, []), []);

        socket.events.length = 0;
        socket.ws.send(JSON.stringify({ type: "resync", chatView: "tail", tailFromMessageId: "m100" }));
        await socket.fence();
        expectWindow(socket.events, window(h, 100));

        socket.events.length = 0;
        socket.ws.send(JSON.stringify({ type: "resync", chatView: "full" }));
        await socket.fence();
        expect(chats(socket.events)).toEqual([
            expect.objectContaining({
                type: "resource",
                kind: "chats",
                characterId: "c",
                id: "k",
                revision: h.revision(),
                data: expect.objectContaining({ message: messages, memos, oocLog }),
            }),
        ]);

        h.job.write(() => ({ chats: [group(h.revision(), [begin("m10", "g")])] }));
        h.job.emit({
            type: "accepted",
            jobId: h.jobId,
            messageId: "m10",
            generationId: "g",
            revision: h.revision(),
            text: "Row 10",
            seq: 0,
        });
        await socket.fence();
        socket.events.length = 0;
        socket.ws.send(JSON.stringify({ type: "resync", chatView: "tail", tailFromMessageId: "m110" }));
        await socket.fence();
        expectWindow(
            socket.events,
            window(
                h,
                10,
                messages.slice(10),
                120,
                ["memos", "oocLog"],
                [{ messageId: "m10", generationId: "g", seq: 0 }],
            ),
        );
    });

    it("patches held tail rows and projects raw checkpoints as streamed references", async () => {
        const h = await tailJob();
        const socket = await h.follow(
            h.jobId,
            "tab",
            "&chatView=tail&tailFromMessageId=m118&rows=streamed&hydration=patch",
        );
        await socket.fence();
        socket.events.length = 0;
        const baseRevision = h.revision();
        h.job.write(() => ({ chats: [group(h.revision(), [{ op: "setText", id: "m119", text: "Edited" }])] }));
        const receipts = h.job.emitRecords({ chats: [{ characterId: "c", id: "k" }] });
        await socket.fence();
        expect(chats(socket.events)).toEqual([
            expect.objectContaining({
                type: "chatPatch",
                baseRevision,
                revision: h.revision(),
                messages: [{ after: "m118", message: m("m119", "Edited") }],
                streaming: [],
            }),
        ]);
        expect(receipts).toEqual([{ kind: "chats", id: "k", characterId: "c", revision: h.revision() }]);

        h.job.write(() => ({ chats: [group(h.revision(), [begin("m119", "g")])] }));
        h.job.emit({
            type: "accepted",
            jobId: h.jobId,
            messageId: "m119",
            generationId: "g",
            revision: h.revision(),
            text: "Edited",
            seq: 0,
        });
        await socket.fence();
        socket.events.length = 0;
        const checkpointBase = h.revision();
        h.job.emit({ type: "chunk", messageId: "m119", generationId: "g", seq: 1, text: "Streamed reply" });
        h.job.write(() => ({ chats: [group(h.revision(), [checkpoint("m119", "g", 1, "Streamed reply")])] }), {
            covers: [{ messageId: "m119", generationId: "g", seq: 1, raw: true }],
        });
        h.job.emitRecords({ chats: [{ characterId: "c", id: "k" }] });
        await socket.fence();
        expect(chats(socket.events)).toEqual([
            expect.objectContaining({
                type: "chatPatch",
                baseRevision: checkpointBase,
                revision: h.revision(),
                messages: [{ after: "m118", id: "m119", streamed: { generationId: "g", seq: 1 } }],
                streaming: [{ messageId: "m119", generationId: "g", seq: 1 }],
            }),
        ]);
    });

    it.each([
        {
            name: "an out-of-window predecessor",
            op: { op: "setText", id: "m118", text: "Changed first held row" },
            start: 118,
            rows: [m("m118", "Changed first held row"), messages[119]],
            total: 120,
            memoCount: 1,
            oocCount: 1,
        },
        {
            name: "a removal outside the window",
            op: { op: "remove", ids: ["m0"] },
            start: 117,
            rows: messages.slice(118),
            total: 119,
            memoCount: 1,
            oocCount: 1,
        },
        {
            name: "an omitted memos merge in metaFields",
            op: { op: "meta", merge: { memos: { extra: { text: "New memo", createdAt: 2, updatedAt: 2 } } } },
            start: 118,
            rows: messages.slice(118),
            total: 120,
            memoCount: 2,
            oocCount: 1,
        },
        {
            name: "an omitted oocLog mergeUnset in metaFields",
            op: { op: "meta", mergeUnset: { oocLog: ["q"] } },
            start: 118,
            rows: messages.slice(118),
            total: 120,
            memoCount: 1,
            oocCount: 0,
        },
    ] satisfies {
        name: string;
        op: ChatOp;
        start: number;
        rows: ReturnType<typeof m>[];
        total: number;
        memoCount: number;
        oocCount: number;
    }[])(
        "replaces an unsafe tail patch for $name with a window",
        async ({ op, start, rows, total, memoCount, oocCount }) => {
            const h = await tailJob();
            const socket = await h.follow(h.jobId, "tab", "&chatView=tail&tailFromMessageId=m118&meta=fields");
            await socket.fence();
            socket.events.length = 0;
            h.job.write(() => ({ chats: [group(h.revision(), [op])] }));
            const receipts = h.job.emitRecords({ chats: [{ characterId: "c", id: "k" }] });
            await socket.fence();
            expectWindow(
                socket.events,
                expect.objectContaining({
                    type: "chatWindow",
                    epoch: h.store.epoch(),
                    characterId: "c",
                    id: "k",
                    revision: h.revision(),
                    data: expect.objectContaining({ message: rows }),
                    startIndex: start,
                    totalMessages: total,
                    hasOlder: true,
                    hasNewer: false,
                    omittedMeta: ["memos", "oocLog"],
                    memoCount,
                    oocCount,
                    streaming: [],
                }),
            );
            expect(receipts).toEqual([{ kind: "chats", id: "k", characterId: "c", revision: h.revision() }]);
        },
    );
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
