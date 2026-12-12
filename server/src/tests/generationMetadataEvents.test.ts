// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { ChatOp } from "../../../shared/chats.ts";
import { setupMetadataJob } from "./generationMetadataHarness.ts";
import { waitFor } from "./testSupport.ts";

async function setup() {
    const { job, store, openOwner, group, admitted, reads } = await setupMetadataJob();
    const attach = async () => {
        const { ws, events } = openOwner();
        await waitFor(() => events.some((event) => event.type !== "handoff"));
        // Every attach opens with the owner's role, before the attach chat.
        expect(events[0].type).toBe("handoff");
        expect(events.filter((event) => event.type === "handoff")).toEqual([
            { type: "handoff", epoch: store.epoch(), owner: "self" },
        ]);
        return {
            // Only chat deliveries count, including those received after attach.
            get events() {
                return events.filter((event) => event.type !== "handoff");
            },
            close: async () => {
                ws.close();
                await waitFor(() => !job.ownerAttached());
            },
        };
    };
    const emit = () => job.emitRecords({ chats: [{ characterId: "c", id: "k" }] });
    const write = (ops: ChatOp[], baseRevision = store.chatRevision("c", "k")) =>
        job.write(() => ({ chats: [group(ops, baseRevision)] }));
    return { store, attach, emit, write, group, admitted, reads };
}

describe("metadata delivery to the job owner", () => {
    it.each([false, true])(
        "sends metadata and any generated rows without reading messages (generating=%s)",
        async (generating) => {
            const h = await setup();
            const owner = await h.attach();
            let baseline = h.admitted;
            if (generating) {
                h.write([{ op: "begin", id: "r", generationId: "g" }]);
                h.emit();
                await waitFor(() => owner.events.length === 2);
                baseline = h.store.chatRevision("c", "k")!;
            }
            const count = owner.events.length;
            const before = h.reads();
            h.write([{ op: "meta", set: { note: "author note", scriptstate: { $x: "1" } } }]);
            const receipts = h.emit();
            await waitFor(() => owner.events.length === count + 1);
            expect(h.reads() - before).toBe(0);
            const patch = owner.events.at(-1)!;
            expect(patch).toMatchObject({
                type: "chatPatch",
                baseRevision: baseline,
                revision: h.store.chatRevision("c", "k"),
                count: 2,
                meta: { note: "author note", scriptstate: { $x: "1" } },
            });
            if (patch.type !== "chatPatch") throw new Error("expected chatPatch");
            expect(patch.meta).not.toHaveProperty("message");
            expect(patch.messages ?? []).toEqual(
                generating ? [{ after: "u", message: { role: "char", chatId: "r", data: "reply" } }] : [],
            );
            expect(patch.streaming).toEqual(generating ? [{ messageId: "r", generationId: "g", seq: 0 }] : []);
            expect(receipts).toEqual([{ kind: "chats", characterId: "c", id: "k", revision: patch.revision }]);
        },
    );

    it("falls back to the full patch when the socket missed another writer's message change", async () => {
        const h = await setup();
        const owner = await h.attach();
        h.store.applyChanges({ chats: [h.group([{ op: "setText", id: "u", text: "other tab" }])] });
        const before = h.reads();
        // This own write is current, but its base is newer than the socket's last taken revision.
        h.write([{ op: "meta", set: { note: "own" } }]);
        h.emit();
        await waitFor(() => owner.events.length === 2);
        expect(h.reads() > before, "the changed transcript must be read").toBe(true);
        expect(owner.events[1]).toMatchObject({
            type: "chatPatch",
            baseRevision: h.admitted,
            revision: h.store.chatRevision("c", "k"),
            meta: { note: "own" },
            messages: [{ after: null, message: { chatId: "u", data: "other tab" } }],
        });
    });

    it("builds nothing without an open socket and reconnects from the last taken copy", async () => {
        const h = await setup();
        const owner = await h.attach();
        h.write([{ op: "meta", set: { note: "taken" } }]);
        h.emit();
        await waitFor(() => owner.events.length === 2);
        const lastTaken = h.store.chatRevision("c", "k")!;
        await owner.close();
        const before = h.reads();
        h.write([{ op: "meta", set: { note: "missed", scriptstate: { $x: "offline" } } }]);
        expect(h.emit()).toEqual([]);
        expect(h.reads() - before).toBe(0);
        expect(owner.events).toHaveLength(2);
        const reattached = await h.attach();
        expect(reattached.events[0]).toMatchObject({
            type: "chatPatch",
            baseRevision: lastTaken,
            revision: h.store.chatRevision("c", "k"),
            meta: { note: "missed", scriptstate: { $x: "offline" } },
        });
    });
});
