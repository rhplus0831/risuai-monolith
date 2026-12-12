import { observeMessagePositions } from "./observeMessagePositions";
import { tick } from "svelte";
import { describe, expect, it, vi } from "vitest";
import type { Chat } from "../../../../shared/database.ts";
import { expectedTextEdit } from "./expectedTextEdit";
import { m, refK } from "./mutationStoresHarness";
import {
    B,
    bumped,
    handRunFrames,
    setupResourceSyncHydrationTests,
    type HydrationServer,
} from "./resourceSyncHydrationHarness";
import type { StoreBackedServer } from "./storeBackedServer";

const { server, alerts } = vi.hoisted(() => ({
    server: { current: null as HydrationServer | null },
    alerts: { error: vi.fn(), normal: vi.fn(), normalWait: vi.fn(async () => undefined) },
}));

vi.mock("../serverAuth", async () =>
    (await import("./serverAuthMock")).createServerAuthMock({
        authFetch: (path, init) => server.current!.fetch(path, init),
    }),
);
vi.mock("../../alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertError: alerts.error,
        alertNormal: alerts.normal,
        alertReloadNotice: alerts.normal,
        alertNormalWait: alerts.normalWait,
    }),
);
vi.mock("src/lang", async () => (await import("./resourceSyncHydrationHarness")).createHydrationLanguageMock());
vi.mock("../../process/modules", async () => (await import("./chatStoreDependencyMocks")).createModulesMock());
vi.mock("../../parser/parser.svelte", async () => (await import("./chatStoreDependencyMocks")).createParserMock());
vi.mock("../../globalApi.svelte", async () => (await import("../../tests/globalApiMock")).createGlobalApiMock());

const boot = setupResourceSyncHydrationTests(server);

type Sync = typeof import("../resourceSync.svelte");
type CharacterStore = typeof import("../characterStore.svelte");

const serverRef = { characterId: "c", chatId: "k" };
/** The same record's token from an earlier incarnation (`seq` one lower). */
const earlierIncarnation = (token: string) => {
    const [epoch, seq, revision] = token.split(":");
    return `${epoch}:${Number(seq) - 1}:${revision}`;
};

describe("resource hydration", () => {
    it("notifies a registered remote owner of a job hydration and reports it applied", async () => {
        const { fake, sync } = await boot();
        const apply = vi.fn();
        sync.setRemoteResourceOwner("inlays", { apply });
        const revision = `${fake.store.epoch()}:42:3`;
        try {
            expect(
                sync.applyHydration({ kind: "inlays", id: "job-image", revision, data: { asset: "image.png" } }),
            ).toBe(true);
            expect(apply.mock.calls).toEqual([["job-image", revision]]);
            await sync.flushResources();
            expect(fake.batchCount()).toBe(0);
        } finally {
            sync.setRemoteResourceOwner("inlays", null);
        }
    });

    it("applies a newer record without echoing it back, and later local edits save on the hydrated revision", async () => {
        const { fake, sync, character, fire } = await boot();
        fake.set("characters", "c", { chaId: "c", name: "C by the job" });
        const record = fake.record("characters", "c")!;
        expect(sync.applyHydration({ kind: "characters", id: "c", revision: record.revision, data: record.data })).toBe(
            true,
        );
        expect(character().name).toBe("C by the job");
        expect(character().chats.map((entry: any) => entry.id)).toEqual(["k", "j"]);
        // The watchers run (the hydrated record is marked), the loop runs: nothing goes out.
        await tick();
        await sync.flushResources();
        vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
        fire("visibilitychange");
        await vi.advanceTimersByTimeAsync(1000);
        fire("pagehide");
        expect(fake.batchCount()).toBe(0);
        expect(alerts.normal).not.toHaveBeenCalled();
        // A genuine edit afterwards saves on the hydrated revision: no conflict, no reload.
        character().name = "C by me";
        await sync.flushResources();
        expect(fake.batchCount()).toBe(1);
        expect(fake.record("characters", "c")!.data).toMatchObject({ name: "C by me" });
        expect(alerts.normal).not.toHaveBeenCalled();
    });

    it("applies consecutive records with a watcher tick between them: the first one's own dirty mark is no local change", async () => {
        const { fake, sync, character } = await boot();
        for (const name of ["C2", "C3"]) {
            fake.set("characters", "c", { chaId: "c", name });
            const record = fake.record("characters", "c")!;
            expect(
                sync.applyHydration({ kind: "characters", id: "c", revision: record.revision, data: record.data }),
            ).toBe(true);
            expect(character().name).toBe(name);
            await tick();
        }
        await sync.flushResources();
        expect(fake.batchCount()).toBe(0);
        expect(character().name).toBe("C3");
    });

    it("keeps a local edit until its save conflicts with the job's update", async () => {
        const { fake, sync, character } = await boot();
        character().name = "local edit";
        await tick();
        fake.set("characters", "c", { chaId: "c", name: "C by the job" });
        const record = fake.record("characters", "c")!;
        expect(sync.applyHydration({ kind: "characters", id: "c", revision: record.revision, data: record.data })).toBe(
            false,
        );
        expect(character().name).toBe("local edit");
        // The local edit goes out on the old revision and conflicts: the ordinary reload applies
        // the server copy (which is the hydrated one) with the notice; nothing of the hydration
        // was written by the client.
        await sync.flushResources();
        expect(fake.batchCount()).toBe(1);
        expect(fake.record("characters", "c")!.data).toMatchObject({ name: "C by the job" });
        expect(character().name).toBe("C by the job");
        expect(alerts.normal).toHaveBeenCalledWith("reloaded");
        await sync.flushResources();
        expect(fake.batchCount()).toBe(1);
    });

    it("defers a job update when a pending character edit has already been reverted", async () => {
        const { fake, sync, character } = await boot();
        const saved = fake.record("characters", "c")!;
        character().name = "outgoing edit";
        fake.holdNextBatch = true;
        const flushing = sync.flushResources();
        await vi.advanceTimersByTimeAsync(0);
        expect(fake.releaseBatch).not.toBeNull();
        try {
            // The mirror matches the saved copy again. Only the pending write blocks the job update.
            character().name = saved.data.name;
            fake.set("characters", "c", { ...saved.data, desc: "job description" });
            const job = fake.record("characters", "c")!;
            expect(sync.applyHydration({ kind: "characters", id: "c", ...job })).toBe(false);
            expect(character().desc).toBe(saved.data.desc);
            expect(sync.heldRecordRevision("characters", "c")).toBe(saved.revision);
        } finally {
            fake.releaseBatch!();
            await flushing;
        }
        // The outgoing edit conflicts. Recovery keeps the revert and adopts the other field.
        expect(character()).toMatchObject({ name: saved.data.name, desc: "job description" });
        expect(sync.heldRecordRevision("characters", "c")).toBe(fake.record("characters", "c")!.revision);
        await sync.flushResources();
        expect(fake.batchCount()).toBe(1);
    });

    it("applies the newest deferred character revision after a save despite an older event arriving last", async () => {
        const { fake, sync, character } = await boot();
        character().name = "local edit";
        fake.holdNextBatchResponse = true;
        const flushing = sync.flushResources();
        await vi.advanceTimersByTimeAsync(0);
        expect(fake.releaseBatchResponse).not.toBeNull();
        try {
            expect(fake.record("characters", "c")!.data).toMatchObject({ name: "local edit" });
            fake.set("characters", "c", { chaId: "c", name: "first update" });
            const first = fake.record("characters", "c")!;
            fake.set("characters", "c", { chaId: "c", name: "latest update" });
            const latest = fake.record("characters", "c")!;
            // A newer event supersedes a deferred copy even if the older event is replayed.
            for (const record of [first, latest, first]) {
                expect(sync.applyHydration({ kind: "characters", id: "c", ...record })).toBe(false);
                expect(character().name).toBe("local edit");
            }
        } finally {
            fake.releaseBatchResponse!();
            await flushing;
        }
        expect(character().name).toBe("latest update");
        expect(sync.heldRecordRevision("characters", "c")).toBe(fake.record("characters", "c")!.revision);
        await tick();
        await sync.flushResources();
        expect(fake.requests.map(({ path }) => path)).toEqual(["/api/resources/batch"]);
    });

    it("ignores an older incarnation or revision, another epoch, an unparsable token, a deletion, hidden kinds, and records it does not hold", async () => {
        const { fake, sync, character } = await boot();
        const record = fake.record("characters", "c")!;
        const data = { chaId: "c", name: "ignored" };
        for (const [label, hydration] of [
            ["same revision", { kind: "characters", id: "c", revision: record.revision, data }],
            ["older revision", { kind: "characters", id: "c", revision: bumped(record.revision, -1), data }],
            [
                "older incarnation",
                { kind: "characters", id: "c", revision: earlierIncarnation(bumped(record.revision, 9)), data },
            ],
            [
                "other epoch",
                { kind: "characters", id: "c", revision: `00000000-0000-4000-8000-000000000000:9:9`, data },
            ],
            ["unparsable", { kind: "characters", id: "c", revision: "r9", data }],
            ["deletion", { kind: "characters", id: "c", revision: bumped(record.revision, 1), data: null }],
            ["hidden", { kind: "llmSecrets", id: "main", revision: bumped(record.revision, 1), data: {} }],
            [
                "unknown record",
                { kind: "characters", id: "zz", revision: bumped(record.revision, 1), data: { chaId: "zz" } },
            ],
            ["unknown kind", { kind: "nope", id: "main", revision: bumped(record.revision, 1), data: {} }],
        ] as [string, Parameters<Sync["applyHydration"]>[0]][]) {
            expect(sync.applyHydration(hydration), label).toBe(false);
        }
        expect(character().name).toBe("C");
        expect(fake.record("characters", "zz")).toBeNull();
        await sync.flushResources();
        expect(fake.batchCount()).toBe(0);
    });
});

describe("chat hydration", () => {
    it("replaces an idle chat with the server copy and moves its revision, without an outgoing write; a busy chat waits for an idle refresh", async () => {
        const { fake, sync, chat, mirrorChat, chatEvent, apply } = await boot();
        const revision = fake.chat("c", "k")!.revision;
        fake.chatBatch([
            {
                ...serverRef,
                baseRevision: revision,
                ops: [{ op: "append", messages: [m("d", "D")], anchor: { end: true } }],
            },
        ]);
        apply("J", chatEvent("J", []));
        expect(mirrorChat()!.message.map((entry) => entry.chatId)).toEqual(["a", "b", "c", "d"]);
        await tick();
        await sync.flushResources();
        await vi.advanceTimersByTimeAsync(1000);
        expect(fake.batchCount()).toBe(0);
        expect(alerts.normal).not.toHaveBeenCalled();
        // A local op afterwards is based on the hydrated revision.
        chat.appendMessage(refK, m("e", "E"));
        await sync.flushResources();
        await vi.advanceTimersByTimeAsync(1000);
        expect(fake.batchCount()).toBe(1);
        expect(fake.batchBodies()[0].chats[0].baseRevision).toBe(
            fake
                .chat("c", "k")!
                .revision.replace(/:\d+$/, `:${Number(revision.slice(revision.lastIndexOf(":") + 1)) + 1}`),
        );
        expect(fake.texts("c", "k")).toEqual(["A", "B", "C", "D", "E"]);
        // The same revision applies too (a hydration at the held revision is not older); an older
        // one, or one of another epoch, changes nothing.
        expect(sync.applyHydration({ ...chatEvent("J", []), job: undefined } as any)).toBe(true);
        expect(sync.applyHydration({ ...chatEvent("J", [], { revision }), job: undefined } as any)).toBe(false);
        // Busy: a pending local op keeps the mirror's copy; the server copy arrives with the idle refresh.
        chat.setChatMeta(refK, { note: "local note" });
        fake.chatBatch([
            {
                ...serverRef,
                baseRevision: fake.chat("c", "k")!.revision,
                ops: [{ op: "append", messages: [m("f", "F")], anchor: { end: true } }],
            },
        ]);
        expect(sync.applyHydration({ ...chatEvent("J", []), job: undefined } as any)).toBe(false);
        expect(mirrorChat()!.message.map((entry) => entry.chatId)).toEqual(["a", "b", "c", "d", "e"]);
        await sync.flushResources();
        // The flush settles the note; the background idle refresh brings the server copy after it.
        await vi.advanceTimersByTimeAsync(1000);
        expect(fake.chat("c", "k")!.data.note).toBe("local note");
        expect(mirrorChat()!.message.map((entry) => entry.chatId)).toEqual(["a", "b", "c", "d", "e", "f"]);
        expect(mirrorChat()!.note).toBe("local note");
    });
});

describe("a job's chat patch", () => {
    /** The same record's token from a later incarnation (`seq` one higher). */
    const laterIncarnation = (token: string) => {
        const [epoch, seq, revision] = token.split(":");
        return `${epoch}:${Number(seq) + 1}:${revision}`;
    };

    it("applies at its base: inserts and replaces its rows as owned copies after their anchors, keeps every other message's object, replaces the meta, moves the held revision, and echoes nothing", async () => {
        const { fake, sync, chat, mirrorChat, text, apply, patchEvent, row, metaNow, serverWrite, ids } = await boot();
        const base = fake.chat("c", "k")!.revision;
        expect(chat.heldChatRevision(refK)).toBe(base);
        const before = chat.findChat(refK)!;
        const [keepA, , keepC] = before.message;
        const revision = serverWrite([
            { op: "append", messages: [m("d", "D", "char")], anchor: { end: true } },
            { op: "setText", id: "b", text: "B by the job" },
            { op: "meta", set: { note: "noted by the job" } },
        ]);
        apply(
            "J",
            patchEvent("J", [], {
                baseRevision: base,
                revision,
                meta: metaNow(),
                messages: [
                    { after: "a", message: row("b") },
                    { after: "c", message: row("d") },
                ],
                count: 4,
            }),
        );
        expect(ids()).toEqual(["a", "b", "c", "d"]);
        expect(text("b")).toBe("B by the job");
        expect(text("d")).toBe("D");
        expect(mirrorChat()!.note).toBe("noted by the job");
        const after = chat.findChat(refK)!;
        expect(after.message[0]).toBe(keepA);
        expect(after.message[2]).toBe(keepC);
        expect(chat.heldChatRevision(refK)).toBe(revision);
        expect(chat.idleChatRefreshes()).toEqual([]);
        // Nothing went out for the patch; a local edit afterwards saves on the patched revision.
        await tick();
        await sync.flushResources();
        expect(fake.batchCount()).toBe(0);
        chat.setMessageText(refK, "a", "mine");
        await sync.flushResources();
        expect(fake.batchCount()).toBe(1);
        expect(fake.texts("c", "k")).toEqual(["mine", "B by the job", "C", "D"]);
        expect(alerts.normal).not.toHaveBeenCalled();
    });

    it("applies a removal, keeping the surviving messages' objects, and a patch spanning several server revisions from the held base", async () => {
        const { fake, chat, text, apply, patchEvent, row, metaNow, serverWrite, ids } = await boot();
        const base = fake.chat("c", "k")!.revision;
        const [keepA, , keepC] = chat.findChat(refK)!.message;
        serverWrite([{ op: "remove", ids: ["b"] }]);
        serverWrite([{ op: "meta", set: { name: "Renamed" } }]);
        const revision = serverWrite([{ op: "setText", id: "c", text: "C later" }]);
        apply(
            "J",
            patchEvent("J", [], {
                baseRevision: base,
                revision,
                meta: metaNow(),
                removed: ["b"],
                messages: [{ after: "a", message: row("c") }],
                count: 2,
            }),
        );
        expect(ids()).toEqual(["a", "c"]);
        expect(text("c")).toBe("C later");
        expect(chat.findChat(refK)!.name).toBe("Renamed");
        expect(chat.findChat(refK)!.message[0]).toBe(keepA);
        expect(chat.findChat(refK)!.message[1]).not.toBe(keepC);
        expect(chat.heldChatRevision(refK)).toBe(revision);
    });

    it("keeps an in-place reroll indexed while applying raw checkpoints and the whole final candidate row", async () => {
        const { fake, sync, chat, apply, chunk, accepted, patchEvent, row, serverWrite, text } = await boot();
        const measurePositions = await observeMessagePositions();
        serverWrite([{ op: "patchMessage", id: "c", set: { role: "char" } }]);
        chat.acceptRemoteChat(fake.chat("c", "k")!);
        const candidates = [
            { id: "old", data: "C" },
            { id: "new", data: "" },
        ];
        const baseRevision = fake.chat("c", "k")!.revision;
        const beginRevision = serverWrite([
            {
                op: "patchMessage",
                id: "c",
                set: { data: "", candidates, selected: 1, scriptstateCheckpoint: { before: { $x: "0" } } },
            },
            { op: "begin", id: "c", generationId: "g" },
        ]);
        expect(["a", "b", "c"].map((id) => chat.messagePositionOf(refK, id))).toEqual([0, 1, 2]);
        const positions = measurePositions();
        const validate = () => {
            expect(measurePositions().lookups).toBeGreaterThan(positions.lookups);
            expect(["a", "b", "c"].map((id) => chat.messagePositionOf(refK, id))).toEqual([0, 1, 2]);
            expect(measurePositions().builds).toBe(positions.builds);
        };
        apply(
            "J",
            patchEvent("J", [{ messageId: "c", generationId: "g", seq: 0 }], {
                baseRevision,
                revision: beginRevision,
                count: 3,
                messages: [{ after: "b", message: row("c") }],
            }),
        );
        const beforeAccepted = measurePositions();
        apply("J", accepted("J", "g", "c"));
        expect(measurePositions()).toEqual({
            builds: beforeAccepted.builds,
            lookups: beforeAccepted.lookups + 1,
        });
        apply("J", chunk("g", 1, "New reply", "c"));
        expect(text("c")).toBe("New reply");
        validate();
        const checkpointRevision = serverWrite([
            { op: "setText", id: "c", text: "New reply", generation: { id: "g", seq: 1 } },
        ]);
        apply("J", {
            type: "chatPatch",
            epoch: fake.store.epoch(),
            characterId: "c",
            id: "k",
            baseRevision: beginRevision,
            revision: checkpointRevision,
            count: 3,
            streaming: [{ messageId: "c", generationId: "g", seq: 1 }],
            messages: [{ after: "b", id: "c", streamed: { generationId: "g", seq: 1 } }],
        });
        expect(text("c")).toBe("New reply");
        expect(chat.heldChatRevision(refK)).toBe(checkpointRevision);
        validate();
        const finalRow = {
            ...row("c"),
            candidates: [candidates[0], { id: "new", data: "New reply", scriptstateAfter: { $x: "2" } }],
            scriptstateCheckpoint: { before: { $x: "0" }, after: { $x: "2" } },
        };
        const revision = serverWrite([
            { op: "setMessage", message: finalRow, generation: { id: "g", seq: 2, final: true } },
        ]);
        apply(
            "J",
            patchEvent("J", [], {
                baseRevision: checkpointRevision,
                revision,
                count: 3,
                messages: [{ after: "b", message: { ...finalRow, candidatesRevision: 2 } }],
            }),
        );
        validate();
        expect(chat.findChat(refK)!.message[2]).toEqual({
            ...m("c", "New reply", "char"),
            candidates: finalRow.candidates,
            selected: 1,
            candidatesRevision: 2,
            scriptstateCheckpoint: finalRow.scriptstateCheckpoint,
        });
        expect(chat.findChat(refK)).toEqual(fake.chat("c", "k")!.data);
        expect(chat.isMessageLocked(refK, "c")).toBe(false);
        await sync.flushResources();
        expect(fake.batchCount()).toBe(0);
    });

    it("installs the job's generated row under the streamed text at a new and at an equal revision, honours the claim as a watermark, and releases the reply at the terminal patch", async () => {
        // The stream's frames run by hand: a chunk after the first in a frame waits for it.
        const runFrames = handRunFrames();
        const { fake, sync, text, locked, apply, chunk, accepted, patchEvent, row, serverWrite } = await boot();
        apply("J", accepted("J", "g1"));
        apply("J", chunk("g1", 1, "RAW ONE"));
        apply("J", chunk("g1", 2, "RAW TWO"));
        runFrames();
        expect(text("b")).toBe("RAW TWO");
        // The job's processed checkpoint covering chunk 2: the stored row shows over the raw text.
        const r0 = fake.chat("c", "k")!.revision;
        const r1 = serverWrite([{ op: "setText", id: "b", text: "PROCESSED TWO" }]);
        apply(
            "J",
            patchEvent("J", [{ messageId: "b", generationId: "g1", seq: 2 }], {
                baseRevision: r0,
                revision: r1,
                messages: [{ after: "a", message: row("b") }],
                count: 3,
            }),
        );
        expect(text("b")).toBe("PROCESSED TWO");
        expect(locked("b")).toBe(true);
        expect(fake.texts("c", "k")).toEqual(["A", "PROCESSED TWO", "C"]);
        // A newer chunk shows over it. An equal-revision patch (nothing stored changed) still carries
        // the generated row and claims 0: the stored text is installed and the newer stream put back.
        apply("J", chunk("g1", 3, "RAW THREE"));
        expect(text("b")).toBe("RAW THREE");
        apply(
            "J",
            patchEvent("J", [{ messageId: "b", generationId: "g1", seq: 0 }], {
                baseRevision: r1,
                revision: r1,
                messages: [{ after: "a", message: row("b") }],
                count: 3,
            }),
        );
        expect(text("b")).toBe("RAW THREE");
        expect(locked("b")).toBe(true);
        // An equal-revision patch claiming chunk 3 shows the stored text over the raw one.
        apply(
            "J",
            patchEvent("J", [{ messageId: "b", generationId: "g1", seq: 3 }], {
                baseRevision: r1,
                revision: r1,
                messages: [{ after: "a", message: row("b") }],
                count: 3,
            }),
        );
        expect(text("b")).toBe("PROCESSED TWO");
        expect(locked("b")).toBe(true);
        // The terminal patch lists nothing streaming: the stored final shows and the lock goes; the
        // terminal event is a no-op and a late chunk of the ended generation is dropped.
        const r2 = serverWrite([{ op: "setText", id: "b", text: "FINAL" }]);
        apply(
            "J",
            patchEvent("J", [], {
                baseRevision: r1,
                revision: r2,
                messages: [{ after: "a", message: row("b") }],
                count: 3,
            }),
        );
        expect(text("b")).toBe("FINAL");
        expect(locked("b")).toBe(false);
        apply("J", { type: "done", epoch: fake.store.epoch(), revision: r2, messageId: "b" });
        apply("J", chunk("g1", 9, "LATE"));
        expect(text("b")).toBe("FINAL");
        await tick();
        await sync.flushResources();
        expect(fake.batchCount()).toBe(0);
    });

    it("locks a reply the patch lists before its stream (a reply appended with `begin`), as a whole copy does", async () => {
        const { fake, chat, text, locked, apply, chunk, accepted, patchEvent, row, serverWrite, ids } = await boot();
        const base = fake.chat("c", "k")!.revision;
        const revision = serverWrite([{ op: "append", messages: [m("r", "", "char")], anchor: { end: true } }]);
        apply(
            "J",
            patchEvent("J", [{ messageId: "r", generationId: "g1", seq: 0 }], {
                baseRevision: base,
                revision,
                messages: [{ after: "c", message: row("r") }],
                count: 4,
            }),
        );
        expect(ids()).toEqual(["a", "b", "c", "r"]);
        expect(locked("r")).toBe(true);
        expect(() => chat.setMessageText(refK, "r", "mine")).toThrow(/being generated/);
        apply("J", accepted("J", "g1", "r", 0));
        apply("J", chunk("g1", 1, "RAW ONE", "r"));
        expect(text("r")).toBe("RAW ONE");
    });

    it("refuses a patch whose base is not the held revision (a missed change), even when its revision is newer, marks the chat for a refresh, and refuses every patch while it is marked; the whole copy then applies and clears the mark", async () => {
        const { fake, sync, chat, apply, patchEvent, row, metaNow, serverWrite, ids } = await boot();
        const r0 = fake.chat("c", "k")!.revision;
        const r1 = serverWrite([{ op: "meta", set: { note: "missed" } }]);
        const r2 = serverWrite([{ op: "append", messages: [m("d", "D")], anchor: { end: true } }]);
        const intermediate = {
            characterId: "c",
            id: "k",
            baseRevision: r1,
            revision: r2,
            messages: [{ after: "c", message: row("d") }],
            count: 4,
        };
        expect(sync.applyPatchHydration(intermediate, { jobId: "J", streaming: [] })).toBe("mismatch");
        expect(ids()).toEqual(["a", "b", "c"]);
        expect(chat.findChat(refK)!.note).toBe("");
        expect(chat.heldChatRevision(refK)).toBe(r0);
        expect(chat.idleChatRefreshes()).toEqual([refK]);
        // Marked: even the patch from the held base is refused (the mirror may not match it any more).
        const exact = { ...intermediate, baseRevision: r0, meta: metaNow() };
        expect(sync.applyPatchHydration(exact, { jobId: "J", streaming: [] })).toBe("mismatch");
        expect(ids()).toEqual(["a", "b", "c"]);
        // The whole copy (what the resync brings) applies and ends the mark.
        apply("J", {
            ...(fake.chat("c", "k") as any),
            type: "resource",
            epoch: fake.store.epoch(),
            kind: "chats",
            streaming: [],
        });
        expect(ids()).toEqual(["a", "b", "c", "d"]);
        expect(chat.findChat(refK)!.note).toBe("missed");
        expect(chat.heldChatRevision(refK)).toBe(r2);
        expect(chat.idleChatRefreshes()).toEqual([]);
        // And the next patch from that copy applies.
        const r3 = serverWrite([{ op: "setText", id: "d", text: "D later" }]);
        expect(
            sync.applyPatchHydration(
                {
                    characterId: "c",
                    id: "k",
                    baseRevision: r2,
                    revision: r3,
                    messages: [{ after: "c", message: row("d") }],
                    count: 4,
                },
                { jobId: "J", streaming: [] },
            ),
        ).toBe("applied");
        expect(chat.heldChatRevision(refK)).toBe(r3);
    });

    it("keeps local work over a patch (`busy`, marked for a refresh) while releasing the locks the copy no longer lists; the refresh reads the chat whole once the work settled", async () => {
        const { fake, sync, chat, text, locked, apply, accepted, patchEvent, row, serverWrite } = await boot();
        apply("J", accepted("J", "g1"));
        chat.setChatMeta(refK, { note: "local note" });
        const r0 = fake.chat("c", "k")!.revision;
        const r1 = serverWrite([{ op: "setText", id: "b", text: "FINAL" }]);
        expect(
            sync.applyPatchHydration(
                {
                    characterId: "c",
                    id: "k",
                    baseRevision: r0,
                    revision: r1,
                    messages: [{ after: "a", message: row("b") }],
                    count: 3,
                },
                { jobId: "J", streaming: [] },
            ),
        ).toBe("busy");
        expect(text("b")).toBe("");
        expect(locked("b")).toBe(false);
        expect(chat.heldChatRevision(refK)).toBe(r0);
        // The local note lands on an older revision (a stale acknowledgement keeps the held revision
        // and the mark), and the background idle refresh then reads the chat whole: the job's text
        // arrives with the note kept.
        await sync.flushResources();
        await vi.advanceTimersByTimeAsync(1000);
        expect(fake.chat("c", "k")!.data.note).toBe("local note");
        expect(fake.requests.filter((request) => request.path === "/api/resources/read")).toHaveLength(1);
        expect(text("b")).toBe("FINAL");
        expect(chat.findChat(refK)!.note).toBe("local note");
        expect(chat.heldChatRevision(refK)).toBe(fake.chat("c", "k")!.revision);
        expect(chat.idleChatRefreshes()).toEqual([]);
        expect(fake.texts("c", "k")).toEqual(["A", "FINAL", "C"]);
    });

    it("ignores a patch of another epoch, one older than the held revision, one of an earlier incarnation, or an inverted one (`old`), and refuses one of a later incarnation (`mismatch`)", async () => {
        const { fake, sync, chat, ids } = await boot();
        const r0 = fake.chat("c", "k")!.revision;
        const job = { jobId: "J", streaming: [] };
        const body = { characterId: "c", id: "k", count: 3 };
        const otherEpoch = (token: string) => `22222222-2222-4333-8444-555555555555${token.slice(token.indexOf(":"))}`;
        expect(sync.applyPatchHydration({ ...body, baseRevision: otherEpoch(r0), revision: otherEpoch(r0) }, job)).toBe(
            "old",
        );
        expect(sync.applyPatchHydration({ ...body, baseRevision: bumped(r0, -1), revision: bumped(r0, -1) }, job)).toBe(
            "old",
        );
        expect(
            sync.applyPatchHydration(
                { ...body, baseRevision: earlierIncarnation(r0), revision: earlierIncarnation(r0) },
                job,
            ),
        ).toBe("old");
        expect(sync.applyPatchHydration({ ...body, baseRevision: bumped(r0, 2), revision: bumped(r0, 1) }, job)).toBe(
            "old",
        );
        expect(chat.idleChatRefreshes()).toEqual([]);
        expect(chat.heldChatRevision(refK)).toBe(r0);
        // The chat was recreated on the server (a later incarnation): the mirror's copy is obsolete.
        expect(
            sync.applyPatchHydration(
                { ...body, baseRevision: laterIncarnation(r0), revision: laterIncarnation(r0) },
                job,
            ),
        ).toBe("mismatch");
        expect(chat.idleChatRefreshes()).toEqual([refK]);
        expect(ids()).toEqual(["a", "b", "c"]);
        expect(chat.heldChatRevision(refK)).toBe(r0);
    });

    it("refuses a patch that does not fit the mirror as a whole, changing nothing: an unknown anchor, a wrong count, a repeated row, a row of a removed id, or a row that would move a message", async () => {
        const { fake, sync, chat, ids } = await boot();
        const r0 = fake.chat("c", "k")!.revision;
        const job = { jobId: "J", streaming: [] };
        const d = m("d", "D");
        const bad = [
            { messages: [{ after: "zz", message: d }], count: 4 },
            { messages: [{ after: "c", message: d }], count: 5 },
            {
                messages: [
                    { after: "c", message: d },
                    { after: "d", message: d },
                ],
                count: 4,
            },
            { removed: ["b"], messages: [{ after: "a", message: m("b", "B") }], count: 3 },
            { messages: [{ after: "c", message: m("a", "A moved") }], count: 3 },
            { messages: [{ after: "a", message: { role: "user", data: "no id" } }], count: 4 },
        ];
        for (const body of bad) {
            const before = [...chat.findChat(refK)!.message];
            expect(chat.idleChatRefreshes()).toEqual([]);
            expect(
                sync.applyPatchHydration(
                    { characterId: "c", id: "k", baseRevision: r0, revision: r0, ...body } as any,
                    job,
                ),
                JSON.stringify(body),
            ).toBe("mismatch");
            expect(ids()).toEqual(["a", "b", "c"]);
            expect([...chat.findChat(refK)!.message]).toEqual(before);
            before.forEach((message, index) => expect(chat.findChat(refK)!.message[index]).toBe(message));
            expect(chat.heldChatRevision(refK)).toBe(r0);
            expect(chat.idleChatRefreshes()).toEqual([refK]);
            // Reset the mark with the whole copy (what the resync brings).
            expect(
                sync.applyHydration({
                    kind: "chats",
                    id: "k",
                    characterId: "c",
                    revision: r0,
                    data: fake.chat("c", "k")!.data,
                }),
            ).toBe(true);
        }
    });
});

// The recovery after a patch the mirror could not take. The send path (`runServerJob`:
// `flushResources`, then `refreshStaleChat`) brings a chat this tab knows is behind current before
// a job is created; a stale mark wakes the save loop even without a lock to release; a very large
// chat takes a patch without the list being read or rewritten whole. The transport's recovery (a
// `busy` copy saved, then `resync`) is covered in `src/ts/network/generationJobs.test.ts` over
// stubs; here the events are applied without a follow, so the send path is exercised alone.
describe("recovery after a refused chat patch", () => {
    /**
     * A reply streams while a local edit pends; the checkpoint patch is `busy`, the edit then lands on
     * an older revision (the held one stays), and the provider stalls: no further patch arrives. At the
     * end, the terminal patch is based on the refused checkpoint's copy, which the mirror never took:
     * a mismatch, and the job has ended.
     */
    async function stalledThenEnded() {
        const b = await boot();
        const { fake, sync, chat, apply, accepted, patchEvent, row, serverWrite } = b;
        apply("J", accepted("J", "g1"));
        const r0 = fake.chat("c", "k")!.revision;
        chat.setChatMeta(refK, { note: "local note" });
        const r1 = serverWrite([{ op: "setText", id: "b", text: "ONE" }]);
        apply(
            "J",
            patchEvent("J", [{ messageId: "b", generationId: "g1", seq: 1 }], {
                baseRevision: r0,
                revision: r1,
                messages: [{ after: "a", message: row("b") }],
                count: 3,
            }),
        );
        await sync.flushResources();
        expect(fake.chat("c", "k")!.data.note).toBe("local note");
        expect(chat.heldChatRevision(refK)).toBe(r0);
        expect(chat.isChatStale(refK)).toBe(true);
        expect(chat.isMessageLocked(refK, "b")).toBe(true);
        // A stalled provider: no checkpoint for a long while, and nothing reads the chat meanwhile
        // (the generation blocks the idle refresh).
        await vi.advanceTimersByTimeAsync(30_000);
        expect(chat.heldChatRevision(refK)).toBe(r0);
        expect(fake.requests.filter((request) => request.path === "/api/resources/read")).toEqual([]);
        // The end: the final write, the terminal patch from the last copy handed over, the result.
        const r3 = serverWrite([{ op: "setText", id: "b", text: "FINAL" }]);
        apply(
            "J",
            patchEvent("J", [], {
                baseRevision: r1,
                revision: r3,
                messages: [{ after: "a", message: row("b") }],
                count: 3,
            }),
        );
        apply("J", { type: "done", epoch: fake.store.epoch(), revision: r3, messageId: "b" });
        expect(chat.isMessageLocked(refK, "b")).toBe(false);
        return { ...b, r0, r3 };
    }

    it("the send path brings the chat current after a terminal mismatch: the flush alone has nothing to wait for, and `refreshStaleChat` then reads the chat whole, so the job names the server's revision", async () => {
        const { fake, sync, chat, text, r0, r3 } = await stalledThenEnded();
        // What `runServerJob` does before creating the job: the flush (nothing is owed: it runs no
        // cycle and the chat stays as it is), then the read of a chat known to be behind.
        await sync.flushResources();
        expect(chat.heldChatRevision(refK)).toBe(r0);
        expect(chat.isChatBehind(refK)).toBe(true);
        expect(await sync.refreshStaleChat(refK)).toBe(true);
        expect(chat.heldChatRevision(refK)).toBe(r3);
        expect(text("b")).toBe("FINAL");
        expect(chat.findChat(refK)!.note).toBe("local note");
        expect(chat.isChatBehind(refK)).toBe(false);
        expect(chat.isChatStale(refK)).toBe(false);
        expect(fake.requests.filter((request) => request.path === "/api/resources/read")).toHaveLength(1);
        // Current: another call reads nothing.
        expect(await sync.refreshStaleChat(refK)).toBe(true);
        expect(fake.requests.filter((request) => request.path === "/api/resources/read")).toHaveLength(1);
    });

    it("without a send, the lock release at the end scheduled the idle refresh, which runs after the save loop's debounce", async () => {
        const { fake, chat, text, r3 } = await stalledThenEnded();
        expect(chat.heldChatRevision(refK)).not.toBe(r3);
        expect(text("b")).not.toBe("FINAL");
        await vi.advanceTimersByTimeAsync(1500);
        expect(chat.heldChatRevision(refK)).toBe(r3);
        expect(text("b")).toBe("FINAL");
        expect(fake.requests.some((request) => request.path === "/api/resources/read")).toBe(true);
    });

    it("`refreshStaleChat` reads nothing and answers false while the chat generates, answers false when a local change arrives during its read (the read is not taken), and true once the next read is taken", async () => {
        const { fake, sync, chat, text, apply, accepted, serverWrite } = await boot();
        const r0 = fake.chat("c", "k")!.revision;
        // Behind by a mismatched patch (which still lists the reply streaming: its lock stays), and
        // generating: not idle, so no read; still behind.
        apply("J", accepted("J", "g1"));
        const r1 = serverWrite([{ op: "setText", id: "a", text: "A1" }]);
        expect(
            sync.applyPatchHydration(
                { characterId: "c", id: "k", baseRevision: r1, revision: r1, count: 3 },
                { jobId: "J", streaming: [{ messageId: "b", generationId: "g1", seq: 0 }] },
            ),
        ).toBe("mismatch");
        expect(chat.isMessageLocked(refK, "b")).toBe(true);
        fake.requests.length = 0;
        expect(await sync.refreshStaleChat(refK)).toBe(false);
        expect(fake.requests).toEqual([]);
        expect(chat.heldChatRevision(refK)).toBe(r0);
        // The job ends: idle. A change typed while the read is in flight keeps the read out (local
        // work is never overwritten): false, and the chat is still behind.
        apply("J", { type: "done", epoch: fake.store.epoch(), revision: r1 });
        const reading = sync.refreshStaleChat(refK);
        chat.setChatMeta(refK, { note: "typed meanwhile" });
        expect(await reading).toBe(false);
        expect(fake.requests.filter((request) => request.path === "/api/resources/read")).toHaveLength(1);
        expect(text("a")).toBe("A");
        expect(chat.isChatBehind(refK)).toBe(true);
        // The second attempt of the send path: the change saved, then the read taken.
        await sync.flushResources();
        expect(await sync.refreshStaleChat(refK)).toBe(true);
        expect(text("a")).toBe("A1");
        expect(chat.findChat(refK)!.note).toBe("typed meanwhile");
        expect(chat.heldChatRevision(refK)).toBe(fake.chat("c", "k")!.revision);
        expect(chat.isChatBehind(refK)).toBe(false);
    });

    it("`refreshStaleChat` answers an unanswered live notice too: the noticed chat is read whole", async () => {
        const { fake, sync, chat, serverWrite } = await boot();
        const refJ = { chaId: "c", chatId: "j" };
        const revision = serverWrite([{ op: "meta", set: { name: "J renamed" } }], "j");
        expect(chat.noteRemoteChat(refJ, revision)).toBe("noticed");
        expect(chat.isChatStale(refJ)).toBe(false);
        expect(chat.isChatBehind(refJ)).toBe(true);
        expect(await sync.refreshStaleChat(refJ)).toBe(true);
        expect(chat.findChat(refJ)!.name).toBe("J renamed");
        expect(chat.heldChatRevision(refJ)).toBe(revision);
        expect(chat.isChatBehind(refJ)).toBe(false);
    });

    it("`chatHydrationHold` tells queued or in-flight work (saved by a flush) from work no save settles (a refusal for a generating message), and `isChatStale` a stale acknowledgement", async () => {
        const { fake, sync, chat, apply, accepted, serverWrite, text } = await boot();
        const capture = vi.fn();
        chat.chatJournal.setConflictListener(capture);
        expect(chat.chatHydrationHold(refK)).toBe("none");
        expect(chat.isChatStale(refK)).toBe(false);
        chat.setChatMeta(refK, { note: "mine" });
        expect(chat.chatHydrationHold(refK)).toBe("saving");
        await sync.flushResources();
        expect(chat.chatHydrationHold(refK)).toBe("none");
        expect(chat.isChatStale(refK)).toBe(false);
        // A write landing on an older revision while the chat generates: a stale acknowledgement keeps
        // the held revision and marks the chat (nothing holds it: a save settled it).
        apply("J", accepted("J", "g1"));
        const r0 = fake.chat("c", "k")!.revision;
        serverWrite([{ op: "setText", id: "a", text: "theirs" }]);
        chat.setChatMeta(refK, { note: "later" });
        await sync.flushResources();
        expect(chat.heldChatRevision(refK)).toBe(r0);
        expect(chat.isChatStale(refK)).toBe(true);
        expect(chat.chatHydrationHold(refK)).toBe("none");
        // A message edit refused for a generating message: its edit of the locked message is dropped,
        // the edit of another message in the group is held until the job ends.
        fake.lock!.addToken("T");
        fake.lock!.acquire({ ...B, messageId: "c" }, { jobId: "J", generationId: "g1", token: "T" });
        chat.setMessageText(refK, "c", "edited");
        chat.setMessageText(refK, "a", "mine");
        await expect(sync.flushResources()).rejects.toThrow(/still being generated/);
        expect(chat.chatHydrationHold(refK)).toBe("held");
        fake.lock!.endJob("T");
        await vi.advanceTimersByTimeAsync(5500);
        expect(fake.texts("c", "k")).toEqual(["theirs", "B", "C"]);
        expect(chat.chatHydrationHold(refK)).toBe("held");
        expect(text("a")).toBe("mine");
        apply("J", { type: "done", epoch: fake.store.epoch(), revision: fake.chat("c", "k")!.revision });
        await vi.advanceTimersByTimeAsync(1500);
        expect(text("a")).toBe("theirs");
        expect(capture).toHaveBeenCalledWith(
            expect.objectContaining({
                scope: "chat",
                target: "c\0k",
                layers: {
                    pending: expect.objectContaining({
                        ops: [{ op: expectedTextEdit("a", "A", "mine"), before: { value: "A" } }],
                    }),
                },
            }),
        );
        expect(chat.chatHydrationHold(refK)).toBe("none");
        expect(chat.isChatStale(refK)).toBe(false);
    });

    it("the end of a job that locked nothing wakes the save loop: the idle refresh reads a chat a terminal mismatch marked stale", async () => {
        const { fake, sync, chat, text, apply, serverWrite } = await boot();
        const r0 = fake.chat("c", "k")!.revision;
        // Another writer's change this tab has not seen (its live feed is down): the mirror holds r0.
        const r1 = serverWrite([{ op: "setText", id: "a", text: "theirs" }]);
        expect(
            sync.applyPatchHydration(
                { characterId: "c", id: "k", baseRevision: r1, revision: r1, count: 3 },
                { jobId: "J", streaming: [] },
            ),
        ).toBe("mismatch");
        apply("J", { type: "done", epoch: fake.store.epoch(), revision: r1 });
        expect(chat.heldChatRevision(refK)).toBe(r0);
        expect(chat.idleChatRefreshes()).toEqual([refK]);
        fake.requests.length = 0;
        await vi.advanceTimersByTimeAsync(1500);
        expect(fake.requests.filter((request) => request.path === "/api/resources/read")).toHaveLength(1);
        expect(text("a")).toBe("theirs");
        expect(chat.heldChatRevision(refK)).toBe(r1);
        expect(chat.isChatStale(refK)).toBe(false);
    });

    /**
     * Hydrates chat `j` with `count` messages, then applies an empty patch at its revision and an
     * append: the list keeps its earlier message objects and only the new row is written.
     */
    async function patchLongChat(count: number) {
        const { fake, sync, chat, serverWrite } = await boot();
        const big = Array.from({ length: count }, (_, index) => m(`m${index}`, "x"));
        const revision = serverWrite([{ op: "append", messages: big, anchor: { end: true } }], "j");
        const refJ = { chaId: "c", chatId: "j" };
        expect(
            sync.applyHydration({
                kind: "chats",
                id: "j",
                characterId: "c",
                revision,
                data: fake.chat("c", "j")!.data,
            }),
        ).toBe(true);
        const held = chat.findChat(refJ)!;
        expect(held.message).toHaveLength(count);
        const [first] = held.message;
        const last = held.message[count - 1];
        expect(
            sync.applyPatchHydration(
                { characterId: "c", id: "j", baseRevision: revision, revision, count },
                { jobId: "J", streaming: [] },
            ),
        ).toBe("applied");
        const next = bumped(revision, 1);
        expect(
            sync.applyPatchHydration(
                {
                    characterId: "c",
                    id: "j",
                    baseRevision: revision,
                    revision: next,
                    messages: [{ after: `m${count - 1}`, message: m("z", "Z", "char") }],
                    count: count + 1,
                },
                { jobId: "J", streaming: [] },
            ),
        ).toBe("applied");
        expect(chat.findChat(refJ)!.message).toHaveLength(count + 1);
        expect(chat.findChat(refJ)!.message[0]).toBe(first);
        expect(chat.findChat(refJ)!.message[count - 1]).toBe(last);
        expect(chat.findChat(refJ)!.message[count].chatId).toBe("z");
        expect(chat.heldChatRevision(refJ)).toBe(next);
    }

    it("applies an empty equal-revision patch and an append on a long chat without reading or rewriting the list: the earlier messages keep their objects", async () => {
        await patchLongChat(3_000);
    });

    // Past the engine's argument limit (about 125,000 in V8): a whole-list spread such as `splice(0, n, ...list)`
    // throws here, which the 3,000-message case above does not show. Building and hydrating the chat
    // takes seconds.
    it(
        "applies the same patches to a chat longer than a call's argument list can hold (150,000 messages)",
        { tags: ["slow"], timeout: 120_000 },
        async () => {
            await patchLongChat(150_000);
        },
    );

    it("places rows by their anchors (an insertion chain, a row after a replaced one, a removal before the anchor, a start insertion), takes removed ids the mirror lacks, and refuses a null anchor on a later row", async () => {
        const { fake, sync, chat, ids } = await boot();
        const job = { jobId: "J", streaming: [] };
        let held = fake.chat("c", "k")!.revision;
        /** A patch from the held revision to the next synthetic one (the planner reads only the mirror). */
        const step = (body: Partial<Parameters<typeof sync.applyPatchHydration>[0]> & { count: number }) => {
            const next = bumped(held, 1);
            const outcome = sync.applyPatchHydration(
                { characterId: "c", id: "k", baseRevision: held, revision: next, ...body },
                job,
            );
            if (outcome === "applied") {
                held = next;
            }
            return outcome;
        };
        const [a, b, c] = chat.findChat(refK)!.message;
        // A chain: e after the inserted d.
        expect(
            step({
                messages: [
                    { after: "c", message: m("d", "D") },
                    { after: "d", message: m("e", "E") },
                ],
                count: 5,
            }),
        ).toBe("applied");
        expect(ids()).toEqual(["a", "b", "c", "d", "e"]);
        expect(chat.findChat(refK)!.message.slice(0, 3)).toEqual([a, b, c]);
        // A replaced row and an insertion anchored on it; the messages before it keep their objects.
        expect(
            step({
                messages: [
                    { after: "a", message: m("b", "B2") },
                    { after: "b", message: m("x", "X") },
                ],
                count: 6,
            }),
        ).toBe("applied");
        expect(ids()).toEqual(["a", "b", "x", "c", "d", "e"]);
        expect(chat.findChat(refK)!.message[0]).toBe(a);
        expect(chat.findChat(refK)!.message[3]).toBe(c);
        expect(chat.findChat(refK)!.message[1].data).toBe("B2");
        // A removal before the row's anchor, and one the mirror lacks (an equal-revision replay).
        expect(step({ removed: ["x", "gone"], messages: [{ after: "d", message: m("e", "E2") }], count: 5 })).toBe(
            "applied",
        );
        expect(ids()).toEqual(["a", "b", "c", "d", "e"]);
        expect(chat.findChat(refK)!.message[4].data).toBe("E2");
        // A start insertion (the first row's null anchor); a null anchor on a later row does not fit.
        expect(step({ messages: [{ after: null, message: m("s", "S") }], count: 6 })).toBe("applied");
        expect(ids()).toEqual(["s", "a", "b", "c", "d", "e"]);
        expect(
            step({
                messages: [
                    { after: "e", message: m("f", "F") },
                    { after: null, message: m("t", "T") },
                ],
                count: 8,
            }),
        ).toBe("mismatch");
        expect(ids()).toEqual(["s", "a", "b", "c", "d", "e"]);
        expect(chat.heldChatRevision(refK)).toBe(held);
    });
});

// A stale acknowledgement keeps the older held revision, so a server copy read or sent before the
// acknowledgement passes the "not older than held" checks although it lacks the edit the server
// holds from the acknowledged revision on. The acknowledged revision is a floor: no copy below it
// is installed (an idle or `refreshStaleChat` read, a job's whole copy or patch), the edit stays in
// the mirror and the stale mark stays for a newer read. Before the fix the older copy replaced the
// mirror without the edit and cleared the mark.
describe("an acknowledged-revision floor after a stale acknowledgement", () => {
    /**
     * Puts an `authFetch` over the fake that, once started, holds every `/api/resources/read`
     * answer (computed when the request arrives) until `release` lets the oldest one through.
     */
    function holdReads(fake: StoreBackedServer) {
        const held: (() => void)[] = [];
        let holding = false;
        server.current = {
            fetch: async (path: string, init?: RequestInit) => {
                const response = await fake.fetch(path, init);
                if (holding && path === "/api/resources/read") {
                    await new Promise<void>((resolve) => held.push(resolve));
                }
                return response;
            },
            close: () => fake.close(),
        };
        /** Spins microtasks (no timers: the fake answers on microtasks alone) until `n` reads are held. */
        const untilHeld = async (n: number) => {
            for (let i = 0; i < 1000 && held.length < n; i += 1) {
                await Promise.resolve();
            }
            expect(held).toHaveLength(n);
        };
        return {
            start: () => {
                holding = true;
            },
            untilHeld,
            release: () => held.shift()!(),
        };
    }
    const copyOf = (fake: StoreBackedServer) => {
        const record = JSON.parse(JSON.stringify(fake.chat("c", "k")!)) as { revision: string; data: Chat };
        return { characterId: "c", id: "k", revision: record.revision, data: record.data };
    };
    const readCount = (fake: StoreBackedServer) =>
        fake.requests.filter((request) => request.path === "/api/resources/read").length;

    it("`refreshStaleChat`: a read issued before the edit's stale acknowledgement and answered after it is dropped, the edit and the stale mark stay, and the next read brings the server's copy with the edit", async () => {
        const { fake, sync, chat, text, serverWrite } = await boot();
        const reads = holdReads(fake);
        const r0 = fake.chat("c", "k")!.revision;
        // Another writer's change, noticed: the send path reads the chat whole before its job.
        const r1 = serverWrite([{ op: "setText", id: "a", text: "theirs" }]);
        expect(chat.noteRemoteChat(refK, r1)).toBe("noticed");
        reads.start();
        const reading = sync.refreshStaleChat(refK);
        await reads.untilHeld(1);
        // Meanwhile an edit is saved: on the held base `r0`, so its acknowledgement is stale (the
        // base stays, the chat is marked), and the background idle read goes out (held too).
        chat.setChatMeta(refK, { note: "mine" });
        const flushing = sync.flushResources();
        await vi.advanceTimersByTimeAsync(0);
        await reads.untilHeld(2);
        const r2 = fake.chat("c", "k")!.revision;
        expect(fake.chat("c", "k")!.data.note).toBe("mine");
        expect(chat.heldChatRevision(refK)).toBe(r0);
        expect(chat.isChatStale(refK)).toBe(true);
        // The first read's answer, the copy at `r1`, arrives now: newer than the held base, but
        // older than the acknowledgement; it lacks the note and is not installed.
        reads.release();
        expect(await reading).toBe(false);
        expect(chat.heldChatRevision(refK)).toBe(r0);
        expect(chat.isChatStale(refK)).toBe(true);
        expect(chat.isChatBehind(refK)).toBe(true);
        expect(chat.findChat(refK)!.note).toBe("mine");
        expect(text("a")).toBe("A");
        // The background read, issued after the acknowledgement: the copy at `r2` with both changes.
        reads.release();
        await vi.advanceTimersByTimeAsync(0);
        await flushing;
        expect(chat.heldChatRevision(refK)).toBe(r2);
        expect(chat.isChatStale(refK)).toBe(false);
        expect(chat.isChatBehind(refK)).toBe(false);
        expect(chat.findChat(refK)!.note).toBe("mine");
        expect(text("a")).toBe("theirs");
        // Current: the send path reads nothing more.
        const before = readCount(fake);
        expect(await sync.refreshStaleChat(refK)).toBe(true);
        expect(readCount(fake)).toBe(before);
        expect(chat.hasUnsavedChatWork()).toBe(false);
    });

    it("a job's remembered whole copy (the callback barrier's retry) and a job patch below the floor are refused under the active lock: busy, marked stale, the edit kept; the job's later copy at the floor applies and ends the mark", async () => {
        const { fake, sync, chat, text, locked, apply, accepted, chatEvent, row, serverWrite } = await boot();
        apply("J", accepted("J", "g1"));
        const r0 = fake.chat("c", "k")!.revision;
        // The job's checkpoint write, and the whole copy it sent for it (remembered for the barrier).
        const r1 = serverWrite([{ op: "setText", id: "b", text: "ONE" }]);
        const remembered = chatEvent("J", [{ messageId: "b", generationId: "g1", seq: 0 }]);
        expect(remembered.revision).toBe(r1);
        const copy1 = JSON.parse(JSON.stringify(remembered.data)) as Chat;
        // A local edit lands on the older base: stale, the floor is its revision `r2`.
        chat.setChatMeta(refK, { note: "mine" });
        await sync.flushResources();
        const r2 = fake.chat("c", "k")!.revision;
        expect(r2).not.toBe(r1);
        expect(fake.chat("c", "k")!.data.note).toBe("mine");
        expect(chat.heldChatRevision(refK)).toBe(r0);
        expect(chat.isChatStale(refK)).toBe(true);
        expect(readCount(fake)).toBe(0);
        // The barrier retries the remembered copy: below the floor, it is not applied (the tab then
        // holds less than the receipt, and the barrier fails; the edit is not lost).
        expect(
            sync.applyHydration({
                kind: "chats",
                characterId: "c",
                id: "k",
                revision: r1,
                data: copy1,
                job: { jobId: "J", streaming: [{ messageId: "b", generationId: "g1", seq: 0 }] },
            }),
        ).toBe(false);
        expect(chat.heldChatRevision(refK)).toBe(r0);
        expect(chat.isChatStale(refK)).toBe(true);
        expect(chat.findChat(refK)!.note).toBe("mine");
        expect(text("b")).toBe("");
        expect(locked("b")).toBe(true);
        // A job patch from the held base to `r1`: it fits the base, but is below the floor too.
        expect(
            sync.applyPatchHydration(
                {
                    characterId: "c",
                    id: "k",
                    baseRevision: r0,
                    revision: r1,
                    messages: [{ after: "a", message: { ...row("b"), data: "ONE" } }],
                    count: 3,
                },
                { jobId: "J", streaming: [{ messageId: "b", generationId: "g1", seq: 0 }] },
            ),
        ).toBe("busy");
        expect(chat.heldChatRevision(refK)).toBe(r0);
        expect(text("b")).toBe("");
        expect(chat.findChat(refK)!.note).toBe("mine");
        // The job's terminal copy at `r2` (the floor): applied, the mark ends, the edit is in it.
        apply("J", chatEvent("J", []));
        expect(chat.heldChatRevision(refK)).toBe(r2);
        expect(chat.isChatStale(refK)).toBe(false);
        expect(chat.findChat(refK)!.note).toBe("mine");
        expect(text("b")).toBe("ONE");
        expect(locked("b")).toBe(false);
        expect(chat.hasUnsavedChatWork()).toBe(false);
    });

    it("a second stale acknowledgement moves the floor up: a read at the first acknowledged revision is dropped as well, and a read at the newest applies with both edits", async () => {
        const { fake, sync, chat, text, apply, accepted, serverWrite } = await boot();
        // This tab's job holds the chat, so no idle read runs while the edits save.
        apply("J", accepted("J", "g1"));
        const r0 = fake.chat("c", "k")!.revision;
        serverWrite([{ op: "setText", id: "a", text: "theirs" }]);
        const copy1 = copyOf(fake);
        chat.setChatMeta(refK, { note: "first" });
        await sync.flushResources();
        const copy2 = copyOf(fake);
        expect(copy2.data.note).toBe("first");
        serverWrite([{ op: "setText", id: "c", text: "theirs too" }]);
        chat.setChatMeta(refK, { note: "second" });
        await sync.flushResources();
        const copy4 = copyOf(fake);
        expect(copy4.data.note).toBe("second");
        expect(chat.heldChatRevision(refK)).toBe(r0);
        expect(chat.isChatStale(refK)).toBe(true);
        expect(readCount(fake)).toBe(0);
        apply("J", { type: "done", epoch: fake.store.epoch(), revision: copy4.revision, messageId: "b" });
        // Reads answered in the order they could have been issued, each as the idle refresh takes
        // them: below the first floor, at the first floor (below the second), at the second.
        const refresh = (copy: ReturnType<typeof copyOf>) =>
            chat.finishIdleChatRefresh(copy, chat.chatNoticeSeq(refK), chat.heldChatRevision(refK));
        expect(refresh(copy1)).toBe(false);
        expect(refresh(copy2)).toBe(false);
        expect(chat.heldChatRevision(refK)).toBe(r0);
        expect(chat.isChatStale(refK)).toBe(true);
        expect(chat.findChat(refK)!.note).toBe("second");
        expect(text("a")).toBe("A");
        expect(refresh(copy4)).toBe(true);
        expect(chat.heldChatRevision(refK)).toBe(copy4.revision);
        expect(chat.isChatStale(refK)).toBe(false);
        expect(chat.findChat(refK)!.note).toBe("second");
        expect(text("a")).toBe("theirs");
        expect(text("c")).toBe("theirs too");
    });

    it("the floor goes with the character's acknowledged deletion: a chat created again under the id (another incarnation, incomparable with the old floor) takes a job copy", async () => {
        const { fake, sync, chat, serverWrite } = await boot();
        const characterStore = await import("../characterStore.svelte");
        const r0 = fake.chat("c", "k")!.revision;
        const r1 = serverWrite([{ op: "setText", id: "a", text: "theirs" }]);
        const copy1 = copyOf(fake);
        chat.setChatMeta(refK, { note: "mine" });
        // The background idle read after the stale acknowledgement fails: the floor and the mark stay.
        // The flush settles its acknowledged write and does not wait for that read.
        fake.failNext = { status: 500, times: 1, match: (path) => path === "/api/resources/read" };
        await expect(sync.flushResources()).resolves.toEqual({ discarded: [], refused: [] });
        await vi.advanceTimersByTimeAsync(0);
        expect(fake.chat("c", "k")!.data.note).toBe("mine");
        expect(chat.heldChatRevision(refK)).toBe(r0);
        expect(chat.isChatStale(refK)).toBe(true);
        expect(sync.applyHydration({ kind: "chats", characterId: "c", id: "k", revision: r1, data: copy1.data })).toBe(
            false,
        );
        // The chat's next group is refused outright (a 400 naming it): quarantined, read no more.
        chat.setMessageText(refK, "a", "mine too");
        fake.failNext = {
            status: 400,
            body: { error: "chats[0] is refused" },
            times: 1,
            match: (path) => path === "/api/resources/batch",
        };
        expect(await sync.flushResources()).toEqual({ discarded: ["chats/c/k"], refused: ["chats/c/k"] });
        expect(alerts.error).toHaveBeenCalledTimes(1);
        expect(chat.isChatStale(refK)).toBe(false);
        // The character is deleted (acknowledged), then added again under its id with a chat `k`.
        expect(characterStore.removeCharacter("c")).toBe(true);
        expect(await sync.flushResources()).toEqual({ discarded: [], refused: [] });
        expect(fake.record("characters", "c")).toBeNull();
        expect(fake.chat("c", "k")).toBeNull();
        characterStore.addCharacter({
            chaId: "c",
            name: "C again",
            chats: [{ id: "k", name: "K again", note: "", localLore: [], message: [m("x", "X")] }],
        });
        expect(await sync.flushResources()).toEqual({ discarded: [], refused: [] });
        expect(fake.texts("c", "k")).toEqual(["X"]);
        const created = fake.chat("c", "k")!.revision;
        expect(chat.heldChatRevision(refK)).toBe(created);
        expect(chat.findChat(refK)!.message[0]!.data).toBe("X");
        // A job copy of the new chat applies: nothing of the old incarnation refuses it.
        const next = serverWrite([{ op: "setText", id: "x", text: "X1" }]);
        expect(
            sync.applyHydration({ kind: "chats", characterId: "c", id: "k", revision: next, data: copyOf(fake).data }),
        ).toBe(true);
        expect(chat.heldChatRevision(refK)).toBe(next);
        expect(chat.findChat(refK)!.message[0]!.data).toBe("X1");
        expect(chat.isChatStale(refK)).toBe(false);
        expect(chat.hasUnsavedChatWork()).toBe(false);
    });
});

describe("a recovery's list read that finds its character gone", () => {
    /**
     * Puts an `authFetch` over the fake that holds the next `/api/resources/read` answer (computed
     * when the request arrives) until `release`; later reads pass.
     */
    function holdNextRead(fake: StoreBackedServer) {
        let release: (() => void) | null = null;
        let armed = true;
        server.current = {
            fetch: async (path: string, init?: RequestInit) => {
                const response = await fake.fetch(path, init);
                if (armed && path === "/api/resources/read") {
                    armed = false;
                    await new Promise<void>((resolve) => {
                        release = resolve;
                    });
                }
                return response;
            },
            close: () => fake.close(),
        };
        return {
            /** Spins microtasks (the fake answers on microtasks alone) until the read is held. */
            untilHeld: async () => {
                for (let i = 0; i < 1000 && !release; i += 1) {
                    await Promise.resolve();
                }
                expect(release).not.toBeNull();
            },
            release: () => release!(),
        };
    }

    /**
     * Another tab deletes `c`; this tab's queued reorder then conflicts and the recovery reads the
     * character's list (`hydrateCharacters`), which the server answers null. That read is held.
     */
    async function startRecovery() {
        const booted = await boot();
        const { fake, sync, chat } = booted;
        const read = holdNextRead(fake);
        fake.store.delete(fake.kind("characters"), "c", fake.record("characters", "c")!.revision);
        chat.reorderChats("c", ["j", "k"]);
        const flushing = sync.flushResources();
        await read.untilHeld();
        const sent = fake.requests.map((request) => request.path);
        expect(sent).toEqual(["/api/resources/batch", "/api/resources/read"]);
        return { ...booted, read, flushing };
    }
    const readCount = (fake: StoreBackedServer) =>
        fake.requests.filter((request) => request.path === "/api/resources/read").length;

    it("keeps a character a job hydration installed while the read was pending (another tab created it again under its id), and takes its list at the next read of the same flush", async () => {
        const { fake, sync, character, read, flushing } = await startRecovery();
        fake.store.applyChanges({
            ops: [{ kind: fake.kind("characters"), id: "c", baseRevision: null, data: { chaId: "c", name: "Again" } }],
        });
        const record = fake.record("characters", "c")!;
        expect(sync.applyHydration({ kind: "characters", id: "c", revision: record.revision, data: record.data })).toBe(
            true,
        );
        read.release();
        // The null answer is older than the held revision: nothing is removed, and `c` stays listed.
        // The conflicting reorder still waits for a list read, so the same flush reads the list again
        // and takes the server's (the old chats are gone there); its sent order differs: reported.
        expect(await flushing).toEqual({ discarded: ["chats/c"], refused: [] });
        expect(readCount(fake)).toBe(2);
        expect(character()?.name).toBe("Again");
        // The list taken left the character without chats, and the first chat made for it is new
        // work after the flush captured its obligations: the next flush saves it.
        await sync.flushResources();
        const ids = character()!.chats.map((entry: Chat) => entry.id);
        expect(ids).not.toContain("j");
        expect(ids).not.toContain("k");
        expect(fake.order("c")!.ids).toEqual(ids);
        expect(alerts.normal.mock.calls).toEqual([["reloaded"]]);
        expect(await sync.flushResources()).toEqual({ discarded: [], refused: [] });
        expect(readCount(fake)).toBe(2);
    });

    it("does not apply an older answer over a same-id recreation made here while the read was pending; the next read, on the new lifetime, decides", async () => {
        const { fake, sync, character, characters, read, flushing } = await startRecovery();
        const characterStore: CharacterStore = await import("../characterStore.svelte");
        expect(characterStore.removeCharacter("c")).toBe(true);
        characterStore.addCharacter({
            chaId: "c",
            name: "Replacement",
            chats: [{ id: "n", name: "N", note: "", localLore: [], message: [m("n1", "New")] }],
        });
        read.release();
        // The held revision did not move, the chats' lifetime did: that answer is not applied. The
        // conflicting reorder still waits for a list read, so the same flush reads again on the new
        // lifetime, with nothing moved: the server's deletion removes the replacement and reports it.
        expect(await flushing).toEqual({ discarded: ["characters/c", "chats/c/n", "chats/c"], refused: [] });
        expect(readCount(fake)).toBe(2);
        expect(character()).toBeUndefined();
        expect(characters().map((entry: any) => entry.chaId)).toEqual([]);
        expect(fake.record("characters", "c")).toBeNull();
        expect(alerts.normal.mock.calls).toEqual([["reloaded"]]);
    });
});
