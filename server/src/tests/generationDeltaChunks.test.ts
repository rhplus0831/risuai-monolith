// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { GenerationEvent } from "../../../shared/jobs.ts";
import { json, waitFor } from "./testSupport.ts";
import {
    base,
    bound,
    checkpoint,
    createOk,
    epoch,
    follow,
    type Followed,
    group,
    listen,
    m,
    request,
    revision,
    signer,
    step,
} from "./generationSocketHarness.ts";

describe("generation delta chunks on the owner socket", () => {
    const until = (owner: Followed, type: GenerationEvent["type"], count = 1) =>
        waitFor(() => owner.events.filter((e) => e.type === type).length >= count);
    function begin(text: string) {
        step((job) => {
            const applied = job.write(() => ({
                chats: [group(job.context.chatRevision, [{ op: "begin", id: "r", generationId: "g1" }])],
            }));
            job.emit({
                type: "accepted",
                jobId: job.id,
                messageId: "r",
                generationId: "g1",
                revision: applied.chats[0].revision!,
                text,
            });
        });
    }

    it("sends UTF-16 prefix deltas across a continuation rewrite and a trim, but full text on attach and chat resync", async () => {
        await listen();
        const jobId = await createOk();
        const owner = await follow(jobId);
        begin("A😀old suffix");
        await until(owner, "accepted");
        step((job) => {
            job.emit({ type: "chunk", messageId: "r", generationId: "g1", text: "A😀new suffix", seq: 1 });
            job.emit({ type: "chunk", messageId: "r", generationId: "g1", text: "A😀new suffix!", seq: 2 });
            job.emit({ type: "chunk", messageId: "r", generationId: "g1", text: "A😀", seq: 3 });
        });
        await until(owner, "chunk", 3);
        const common = { type: "chunk", epoch, messageId: "r", generationId: "g1" };
        expect(owner.events.filter((e) => e.type === "chunk")).toEqual([
            { ...common, seq: 1, base: 0, keep: 3, text: "new suffix" },
            { ...common, seq: 2, base: 1, keep: 13, text: "!" },
            { ...common, seq: 3, base: 2, keep: 3, text: "" },
        ]);
        const resumed = await follow(jobId, { attach: 2 });
        await until(resumed, "accepted");
        expect(resumed.events.find((e) => e.type === "accepted")).toMatchObject({ text: "A😀", seq: 3 });
        const before = resumed.events.length;
        resumed.ws.send(JSON.stringify({ type: "resync" }));
        await until(resumed, "accepted", 2);
        expect(resumed.events.slice(before).map((e) => e.type)).toEqual(["resource", "accepted"]);
        expect(resumed.events.at(-1)).toMatchObject({ text: "A😀", seq: 3 });
        resumed.ws.close();
    });

    it("answers reply resync with only the live full reply, including an unlocked handoff, and keeps the next delta base", async () => {
        await listen();
        const jobId = await createOk();
        const owner = await follow(jobId);
        begin("seed");
        await until(owner, "accepted");
        step((job) => job.emit({ type: "chunk", messageId: "r", generationId: "g1", text: "seed next", seq: 7 }));
        await until(owner, "chunk");
        const start = owner.events.length;
        owner.ws.send(JSON.stringify({ type: "resyncReply" }));
        await until(owner, "accepted", 2);
        expect(owner.events.slice(start)).toEqual([
            {
                type: "accepted",
                epoch,
                jobId,
                messageId: "r",
                generationId: "g1",
                revision: expect.any(String),
                text: "seed next",
                seq: 7,
            },
        ]);
        step((job) => job.emit({ type: "chunk", messageId: "r", generationId: "g1", text: "seed next!", seq: 8 }));
        await until(owner, "chunk", 2);
        expect(owner.events.at(-1)).toEqual({
            type: "chunk",
            epoch,
            messageId: "r",
            generationId: "g1",
            seq: 8,
            base: 7,
            keep: 9,
            text: "!",
        });
        step((job) => {
            job.write(() => ({ chats: [group(job.context.chatRevision, [checkpoint(1, "stored final", true)])] }));
            // The runner announces its next reply before acquiring its new lock.
            job.emit({
                type: "accepted",
                jobId: job.id,
                messageId: "r",
                generationId: "g2",
                revision: job.context.chatRevision,
                text: "handoff",
                seq: 0,
            });
        });
        await until(owner, "accepted", 3);
        const unlocked = owner.events.length;
        owner.ws.send(JSON.stringify({ type: "resyncReply" }));
        await until(owner, "accepted", 4);
        expect(owner.events.slice(unlocked)).toEqual([
            {
                type: "accepted",
                epoch,
                jobId,
                messageId: "r",
                generationId: "g2",
                revision: expect.any(String),
                text: "handoff",
                seq: 0,
            },
        ]);
        owner.ws.close();
    });

    it("sends no reply resync answer before a message exists or after the job ends", async () => {
        await listen();
        const jobId = await createOk();
        const owner = await follow(jobId, { keepOpen: true });
        step((job) => job.emit({ type: "accepted", jobId: job.id, revision: job.context.chatRevision, text: "" }));
        await until(owner, "accepted");
        const start = owner.events.length;
        // A following whole-chat resync is an ordered fence on the same client socket.
        owner.ws.send(JSON.stringify({ type: "resyncReply" }));
        owner.ws.send(JSON.stringify({ type: "resync" }));
        await until(owner, "accepted", 2);
        expect(owner.events.slice(start).map((e) => e.type)).toEqual(["resource", "accepted"]);
        begin("finished");
        await until(owner, "accepted", 3);
        step((job) => {
            job.emit({ type: "done", messageId: "r", revision: null });
            return "end";
        });
        await until(owner, "done");
        owner.ws.send(JSON.stringify({ type: "resyncReply" }));
        await owner.fence();
        expect(owner.events.filter((e) => e.type === "accepted")).toHaveLength(3);
        owner.ws.close();
        await owner.closed;
    });

    it("puts committed patches on both live sockets and omits patches from HTTP batches", async () => {
        await listen();
        const sockets: WebSocket[] = [];
        const frames: Record<string, any>[][] = [[], []];
        for (const seen of frames) {
            const ws = new WebSocket(
                `${base.replace("http", "ws")}/api/events/ws?risu-auth=${encodeURIComponent(await signer.jwt())}`,
            );
            sockets.push(ws);
            ws.onmessage = (event) => seen.push(JSON.parse(String(event.data)));
        }
        try {
            await waitFor(() => frames.every((seen) => seen.length === 1));
            const baseRevision = (await revision()).revision;
            const response = await request(
                "/api/resources/batch",
                json({ chats: [group(baseRevision, [{ op: "setText", id: "r", text: "checkpoint" }])] }),
            );
            expect(response.status).toBe(200);
            const body = (await response.json()) as { chats: { revision: string }[] };
            await waitFor(() => frames.every((seen) => seen.length === 2));
            expect(body.chats[0]).toEqual({ characterId: "c", id: "k", revision: body.chats[0].revision });
            for (const seen of frames)
                expect(seen[1]).toEqual({
                    type: "change",
                    epoch,
                    changes: {
                        resources: [],
                        chatOrders: [],
                        chats: [
                            {
                                characterId: "c",
                                id: "k",
                                revision: body.chats[0].revision,
                                trashedAt: null,
                                summary: {
                                    characterId: "c",
                                    id: "k",
                                    revision: body.chats[0].revision,
                                    name: "K",
                                    fmIndex: -1,
                                    promptPresetId: bound.presetId,
                                    modelPresetId: bound.modelPresetId,
                                    bindedPersona: bound.personaId,
                                    lastMessagePreview: "checkpoint",
                                },
                                patch: {
                                    baseRevision,
                                    count: 2,
                                    messages: [{ after: "u", message: m("r", "checkpoint", "char") }],
                                },
                            },
                        ],
                    },
                    cursor: expect.any(Number),
                });
        } finally {
            sockets.forEach((ws) => ws.close());
        }
    });
});
