// @vitest-environment node
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { heldHash, loreEntryNames, type ChatOp } from "../../../shared/chats.ts";
import type { loreBook } from "../../../shared/database.ts";
import { MAX_OOC_EXCHANGES, oocPrune, type OocExchange } from "../../../shared/ooc.ts";
import { createChangeFeed, type ChangeFeedEvent } from "../data/changeFeed.ts";
import { createCheckpointService } from "../data/checkpointService.ts";
import {
    createResourceStore,
    ResourceBatchConflictError,
    type ResourceStore,
    ResourceValidationError,
} from "../data/resourceStore.ts";
import { createGenerationLock } from "../jobs/generationLock.ts";
import { deleteChatThroughTrash } from "./chatDeletion.ts";
import { installSnapshot } from "./stagedRestore.ts";
import {
    registerChatStoreHooks,
    bumped,
    chat,
    createCharacter,
    fileStore,
    group,
    kinds,
    m,
    memoryStore,
    messageIds,
    rejects,
    seed,
    snapshotState,
    stores,
    tempDir,
    text,
} from "./chatStoreHarness.ts";

// Per-chat toggles, job memory writes, and chat metadata and script state merges.

registerChatStoreHooks();

describe("per-chat toggle metadata", () => {
    it("accepts GLGlobalVariables meta.merge on an older revision and keeps both writers' entries", () => {
        const store = memoryStore();
        const base = seed(store).chat;
        const first = store.applyChanges({
            chats: [group("k", base, [{ op: "meta", merge: { GLGlobalVariables: { toggle_flag: "0" } } }])],
        });
        const second = store.applyChanges({
            chats: [group("k", base, [{ op: "meta", merge: { GLGlobalVariables: { toggle_title: "second tab" } } }])],
        });
        expect(second.chats[0].revision).not.toBe(first.chats[0].revision);
        expect(chat(store, "k")!.data.GLGlobalVariables).toEqual({ toggle_flag: "0", toggle_title: "second tab" });
        store.applyChanges({
            chats: [group("k", base, [{ op: "meta", merge: { GLGlobalVariables: { toggle_flag: "1" } } }])],
        });
        expect(chat(store, "k")!.data.GLGlobalVariables).toEqual({ toggle_flag: "1", toggle_title: "second tab" });
    });

    it("a whole-map set still replaces GLGlobalVariables instead of merging its entries", () => {
        const store = memoryStore();
        const base = seed(store).chat;
        store.applyChanges({
            chats: [
                group("k", base, [{ op: "meta", set: { GLGlobalVariables: { toggle_old: "old", toggle_flag: "1" } } }]),
            ],
        });
        store.applyChanges({
            chats: [group("k", base, [{ op: "meta", set: { GLGlobalVariables: { toggle_flag: "0" } } }])],
        });
        expect(chat(store, "k")!.data.GLGlobalVariables).toEqual({ toggle_flag: "0" });
    });
});

describe("job memory writes", () => {
    function openMemoryStore(file = ":memory:") {
        const guard = createGenerationLock();
        guard.addToken("memory-job");
        return createResourceStore({ file, kinds, guard });
    }

    const hypaMemory = (...chunks: string[]) => ({
        lastMainChunkID: chunks.length,
        chunks: chunks.map((text, index) => ({ mainChunkID: index + 1, text })),
        mainChunks: chunks.map((text, index) => {
            const messageId = index === 0 ? "a" : "b";
            return { id: index + 1, text, chatMemos: [messageId], lastChatMemo: messageId };
        }),
    });

    it("identifies refused operations and memory fields in a mixed group and replays the same receipt", () => {
        const store = openMemoryStore();
        stores.push(store);
        const question = (id: string): OocExchange => ({
            id,
            segment: "s",
            anchorMessageId: "a",
            question: "Why?",
            time: 1,
        });
        const answer = (id: string, text: string) => ({ ...question(id), answer: text });
        const complete = (id: string): ChatOp => ({
            op: "meta",
            ifOocUnanswered: id,
            merge: { oocLog: { [id]: answer(id, `Recovered ${id}`) } },
        });
        const base = store.applyChanges({
            chats: [
                group("k", seed(store).chat, [
                    {
                        op: "meta",
                        merge: { oocLog: { q: answer("q", "First Q"), r: question("r"), s: answer("s", "First S") } },
                    },
                ]),
            ],
        }).chats[0].revision;
        store.applyChanges(
            { chats: [group("k", base, [{ op: "meta", set: { supaMemoryData: "Job summary" } }])] },
            { jobToken: "memory-job" },
        );
        const independentMemory = hypaMemory("Recovered chunk");
        const mixed = {
            ...group("k", base, [
                complete("q"),
                {
                    op: "meta",
                    set: { supaMemoryData: "Older summary", hypaV2Data: independentMemory, note: "Recovered note" },
                },
                complete("r"),
                complete("s"),
            ]),
            groupId: "mixed-recovery-edit",
        };
        const receipt = store.applyChanges({ chats: [mixed] }).chats[0];

        expect(receipt).toMatchObject({
            refusedMeta: [{ index: 0 }, { index: 1, memoryFields: ["supaMemoryData"] }, { index: 3 }],
            memoryRefused: true,
            oocAnswerRefusals: ["answered"],
        });
        expect(chat(store, "k")!.data).toMatchObject({
            supaMemoryData: "Job summary",
            hypaV2Data: independentMemory,
            note: "Recovered note",
            oocLog: { q: answer("q", "First Q"), r: answer("r", "Recovered r"), s: answer("s", "First S") },
        });
        store.applyChanges({ chats: [group("k", receipt.revision, [{ op: "meta", set: { note: "Newer note" } }])] });
        expect(store.applyChanges({ chats: [{ ...mixed, retry: true }] }).chats[0]).toEqual(receipt);
        expect(chat(store, "k")!.data.note).toBe("Newer note");
    });

    it("refuses only stale fields written by a job and remembers the refusal on replay", () => {
        const store = openMemoryStore();
        stores.push(store);
        const base = seed(store).chat;
        const generated = hypaMemory("Job chunk");
        const job = store.applyChanges(
            { chats: [group("k", base, [{ op: "meta", set: { hypaV2Data: generated } }])] },
            { jobToken: "memory-job" },
        ).chats[0];
        const stale = {
            ...group("k", base, [
                {
                    op: "meta",
                    set: {
                        hypaV2Data: hypaMemory("Stale chunk"),
                        supaMemoryData: "Independent summary",
                        note: "Same op",
                    },
                },
                { op: "meta", set: { name: "Next op" } },
            ]),
            groupId: "mixed-memory-edit",
        };
        const receipt = store.applyChanges({ chats: [stale] }).chats[0];
        expect(receipt).toMatchObject({ stale: true, memoryRefused: true, revision: bumped(job.revision!, 2) });
        expect(chat(store, "k")!.data).toMatchObject({
            hypaV2Data: generated,
            supaMemoryData: "Independent summary",
            note: "Same op",
            name: "Next op",
        });
        expect(store.applyChanges({ chats: [{ ...stale, retry: true }] }).chats[0]).toEqual(receipt);

        // The HypaV2 base is current for this field even though the chat has newer sibling edits.
        const fresh = hypaMemory("Fresh chunk edit");
        expect(
            store.applyChanges({ chats: [group("k", job.revision, [{ op: "meta", set: { hypaV2Data: fresh } }])] })
                .chats[0].memoryRefused,
        ).toBeUndefined();
        const summary = store.applyChanges(
            { chats: [group("k", base, [{ op: "meta", set: { supaMemoryData: "Job summary" } }])] },
            { jobToken: "memory-job" },
        ).chats[0];
        const refused = store.applyChanges({ chats: [group("k", base, [{ op: "meta", unset: ["supaMemoryData"] }])] })
            .chats[0];
        expect(refused).toMatchObject({ memoryRefused: true, revision: summary.revision });
        expect(chat(store, "k")!.data).toMatchObject({ hypaV2Data: fresh, supaMemoryData: "Job summary" });
    });

    it("opens a pre-stamp database and preserves refusal boundaries across restart, rollback, and restore", async () => {
        const dir = tempDir();
        const file = path.join(dir, "memory.sqlite");
        const old = openMemoryStore(file);
        const base = seed(old).chat;
        old.close();
        const legacy = new DatabaseSync(file);
        legacy.exec("DROP TABLE IF EXISTS chatMemoryWrites");
        legacy.close();

        const set = (supaMemoryData: string): ChatOp => ({ op: "meta", set: { supaMemoryData } });
        const manual = openMemoryStore(file);
        let beforeJob: string;
        try {
            manual.applyChanges({ chats: [group("k", base, [{ op: "meta", set: { note: "Newer note" } }])] });
            beforeJob = manual.applyChanges({ chats: [group("k", base, [set("Legacy edit")])] }).chats[0].revision!;
            expect(chat(manual, "k")!.data.supaMemoryData).toBe("Legacy edit");
            manual.applyChanges({ chats: [group("k", beforeJob, [set("Job summary")])] }, { jobToken: "memory-job" });
        } finally {
            manual.close();
        }
        const store = openMemoryStore(file);
        stores.push(store);
        const current = () => chat(store, "k")!.revision;
        expect(
            store.applyChanges({ chats: [group("k", beforeJob, [set("Stale after restart")])] }).chats[0],
        ).toMatchObject({ memoryRefused: true, revision: current() });

        const jobRevision = current();
        expect(() =>
            store.applyChanges(
                {
                    chats: [
                        group("k", jobRevision, [set("Rolled back")]),
                        group("absent", jobRevision, [set("Absent")]),
                    ],
                },
                { jobToken: "memory-job" },
            ),
        ).toThrow(ResourceBatchConflictError);
        store.applyChanges({ chats: [group("k", jobRevision, [{ op: "meta", set: { note: "Later note" } }])] });
        store.applyChanges({ chats: [group("k", jobRevision, [set("Fresh after rollback")])] });
        expect(chat(store, "k")!.data.supaMemoryData).toBe("Fresh after rollback");

        const checkpoint = store.checkpoints.save("c", "k", "Before next job", "manual")!;
        const beforeRestore = current();
        store.applyChanges(
            { chats: [group("k", beforeRestore, [set("New job summary")])] },
            { jobToken: "memory-job" },
        );
        const checkpoints = createCheckpointService({ store, busy: () => false, memoryTasks: null });
        expect(
            checkpoints.load({
                epoch: store.epoch(),
                body: { characterId: "c", chatId: "k", id: checkpoint.id, chatBaseRevision: current() },
            }).status,
        ).toBe(200);
        expect(chat(store, "k")!.data.supaMemoryData).toBe("Fresh after rollback");
        expect(() =>
            store.applyChanges({ chats: [group("k", beforeRestore, [set("Before checkpoint restore")])] }),
        ).toThrow(ResourceBatchConflictError);

        const snapshot = path.join(dir, "snapshot.sqlite");
        await store.backupTo(snapshot);
        await installSnapshot(store, snapshot, kinds);
        const restored = current();
        expect(chat(store, "k")!.data.supaMemoryData).toBe("Fresh after rollback");
        store.applyChanges({ chats: [group("k", restored, [{ op: "meta", set: { note: "After restore" } }])] });
        store.applyChanges({ chats: [group("k", restored, [set("Fresh after restore")])] });
        expect(chat(store, "k")!.data.supaMemoryData).toBe("Fresh after restore");

        store.applyChanges(
            { chats: [group("k", current(), [set("Job summary before deletion")])] },
            { jobToken: "memory-job" },
        );
        store.applyChanges({ chats: [group("j", null, [{ op: "create", chat: {} as never }])] });
        deleteChatThroughTrash(store, "c", "k");
        const recreated = store.applyChanges({
            chats: [group("k", null, [{ op: "create", chat: { id: "k", message: [] } as never }])],
        }).chats[0].revision!;
        expect(() => store.applyChanges({ chats: [group("k", restored, [set("Previous incarnation")])] })).toThrow(
            ResourceBatchConflictError,
        );
        store.applyChanges({ chats: [group("k", recreated, [{ op: "meta", set: { note: "Recreated chat" } }])] });
        store.applyChanges({ chats: [group("k", recreated, [set("Fresh incarnation")])] });
        expect(chat(store, "k")!.data.supaMemoryData).toBe("Fresh incarnation");
    });
});

describe("meta merge", () => {
    function storeWithLegacyMemos() {
        const dir = tempDir();
        const store = fileStore(dir);
        seed(store);
        const db = new DatabaseSync(path.join(dir, "live.sqlite"));
        try {
            db.exec(
                "UPDATE chatMetadata SET meta = json_set(meta, '$.memos', json('[]')) WHERE chatSeq = (SELECT seq FROM chats WHERE id = 'k')",
            );
        } finally {
            db.close();
        }
        expect(chat(store, "k")!.data.memos).toEqual([]);
        return store;
    }

    it.each(["a metadata edit", "a whole-chat replacement"])("preserves malformed stored memos through %s", (write) => {
        const store = storeWithLegacyMemos();
        const before = chat(store, "k")!;
        const op: ChatOp =
            write === "a metadata edit"
                ? { op: "meta", set: { name: "Renamed" } }
                : { op: "replace", chat: { ...before.data, name: "Renamed" } };

        expect(() => store.applyChanges({ chats: [group("k", before.revision, [op])] })).not.toThrow();
        expect(chat(store, "k")!.data).toMatchObject({ name: "Renamed", memos: [], message: before.data.message });
    });

    it("repairs malformed stored memos through unset, set, and merge operations", () => {
        const memo = { text: "New memo", createdAt: 1, updatedAt: 1 };
        const repairs: { op: ChatOp; memos: unknown }[] = [
            { op: { op: "meta", unset: ["memos"] }, memos: undefined },
            { op: { op: "meta", set: { memos: {} } }, memos: {} },
            { op: { op: "meta", merge: { memos: { note: memo } } }, memos: { note: memo } },
        ];
        for (const { op, memos } of repairs) {
            const store = storeWithLegacyMemos();
            const before = chat(store, "k")!;
            store.applyChanges({ chats: [group("k", before.revision, [op])] });
            const repaired = chat(store, "k")!;
            store.applyChanges({ chats: [group("k", repaired.revision, [{ op: "meta", set: { name: "Renamed" } }])] });
            const { name, memos: savedMemos, message } = chat(store, "k")!.data;
            expect({ name, memos: savedMemos, message }).toEqual({
                name: "Renamed",
                memos,
                message: before.data.message,
            });
        }
    });

    it("merges and removes memos on stale revisions while keeping another writer's entries", () => {
        const store = memoryStore();
        const base = seed(store).chat;
        const first = { text: "First writer", createdAt: 0, updatedAt: 1 };
        const second = { text: "Second writer", createdAt: 0, updatedAt: 2 };
        store.applyChanges({ chats: [group("k", base, [{ op: "meta", merge: { memos: { first } } }])] });
        const added = store.applyChanges({ chats: [group("k", base, [{ op: "meta", merge: { memos: { second } } }])] })
            .chats[0];
        expect(added).toMatchObject({ stale: true });
        expect(chat(store, "k")!.data.memos).toEqual({ first, second });
        const updated = { ...second, text: "Revised note", updatedAt: 3 };
        store.applyChanges({ chats: [group("k", base, [{ op: "meta", merge: { memos: { second: updated } } }])] });
        expect(chat(store, "k")!.data.memos).toEqual({ first, second: updated });
        const removed = store.applyChanges({
            chats: [group("k", base, [{ op: "meta", mergeUnset: { memos: ["first"] } }])],
        }).chats[0];
        expect(removed).toMatchObject({ stale: true });
        expect(chat(store, "k")!.data.memos).toEqual({ second: updated });
    });

    it.each(["merge", "set", "create", "replace"] as const)(
        "refuses malformed memos in a %s and keeps stored data",
        (write) => {
            const store = memoryStore();
            const base = seed(store).chat;
            const memos = { bad: { text: "Bad pin", createdAt: 0, updatedAt: 1, pinned: false } };
            const op: ChatOp =
                write === "merge" || write === "set"
                    ? { op: "meta", [write]: { memos } }
                    : { op: write, chat: { name: "K", note: "", localLore: [], message: [], memos } as never };
            const before = snapshotState(store);
            expect(() =>
                store.applyChanges({
                    chats: [group(write === "create" ? "new" : "k", write === "create" ? null : base, [op])],
                }),
            ).toThrow(ResourceValidationError);
            expect(snapshotState(store)).toBe(before);
        },
    );

    it("merges an OOC exchange on an older revision while keeping another device's exchange", () => {
        const store = memoryStore();
        const base = seed(store).chat;
        const first = {
            id: "first",
            segment: "s",
            anchorMessageId: "a",
            question: "Why?",
            answer: "Because.",
            time: 1,
        };
        const second = { id: "second", segment: "s", anchorMessageId: "a", question: "How?", time: 2 };
        store.applyChanges({
            chats: [group("k", base, [{ op: "meta", merge: { oocLog: { first } } }])],
        });
        store.applyChanges({
            chats: [group("k", base, [{ op: "meta", merge: { oocLog: { second } } }])],
        });
        expect(chat(store, "k")!.data.oocLog).toEqual({ first, second });
        expect(chat(store, "k")!.data.message).toEqual([m("a", "A"), m("b", "B"), m("c", "C")]);
    });

    describe("conditional OOC answers", () => {
        const question: OocExchange = { id: "q", segment: "s", anchorMessageId: null, question: "Why?", time: 1 };
        const complete = (answer: string): Extract<ChatOp, { op: "meta" }> => ({
            op: "meta",
            ifOocUnanswered: question.id,
            merge: { oocLog: { q: { ...question, answer } } },
        });

        it("validates a single matching answered exchange before changing the chat", () => {
            const store = memoryStore();
            const base = seed(store).chat;
            const valid = complete("");
            const bad = [
                { ...valid, ifOocUnanswered: {} },
                { ...valid, ifOocUnanswered: "another" },
                { ...valid, merge: { oocLog: { q: question } } },
                { ...valid, merge: { oocLog: { q: { ...question, answer: "", time: "invalid" } } } },
                { ...valid, set: { note: "Independent edit" } },
                { ...valid, mergeUnset: { oocLog: ["q"] } },
                { ...valid, mergeUnset: { scriptstate: ["another"] } },
                {
                    ...valid,
                    merge: { oocLog: { q: { ...question, answer: "" }, r: { ...question, id: "r", answer: "" } } },
                },
                { ...valid, merge: { scriptstate: { q: "Wrong map" } } },
            ];
            const before = chat(store, "k");
            for (const invalid of bad) {
                expect(() =>
                    store.applyChanges({
                        chats: [
                            {
                                ...group("k", base, [{ op: "meta", set: { note: "Rolled back" } }]),
                                ops: [{ op: "meta", set: { note: "Rolled back" } }, invalid],
                            },
                        ],
                    }),
                ).toThrow(/ifOocUnanswered/);
                expect(chat(store, "k")).toEqual(before);
            }
        });

        it("keeps an empty winning answer, remembers a refusal, and leaves a removed exchange absent", () => {
            const store = memoryStore();
            const base = seed(store).chat;
            store.applyChanges({ chats: [group("k", base, [{ op: "meta", merge: { oocLog: { q: question } } }])] });
            const won = store.applyChanges({ chats: [group("k", base, [complete("")])] }).chats[0].revision!;
            const losing = {
                ...group("k", base, [complete("Late answer"), { op: "meta", set: { note: "Sibling note" } }]),
                groupId: "losing-answer",
            };
            const refused = store.applyChanges({ chats: [losing] }).chats[0];
            expect(refused).toMatchObject({ revision: bumped(won, 1), oocAnswerRefusals: ["answered"] });
            expect(store.applyChanges({ chats: [{ ...losing, retry: true }] }).chats[0]).toEqual(refused);
            expect(chat(store, "k")!.data).toMatchObject({
                oocLog: { q: { ...question, answer: "" } },
                note: "Sibling note",
            });

            const oldTab = { ...question, answer: "Unconditional legacy write" };
            store.applyChanges({
                chats: [group("k", refused.revision, [{ op: "meta", merge: { oocLog: { q: oldTab } } }])],
            });
            expect(chat(store, "k")!.data.oocLog?.q).toEqual(oldTab);
            const deleted = store.applyChanges({
                chats: [group("k", base, [{ op: "meta", mergeUnset: { oocLog: ["q"] } }])],
            }).chats[0].revision;
            expect(
                store.applyChanges({ chats: [group("k", deleted, [complete("Late answer")])] }).chats[0],
            ).toMatchObject({ revision: deleted, oocAnswerRefusals: ["missing"] });
            expect(chat(store, "k")!.data.oocLog).toEqual({});
        });

        it("completes a question after pruning a full log and leaves unrelated operations eligible", () => {
            const store = memoryStore();
            const base = seed(store).chat;
            const earlier = Array.from({ length: MAX_OOC_EXCHANGES }, (_, index) => {
                const id = `earlier-${index}`;
                return { ...question, id, segment: "earlier", question: id, time: index, answer: "Saved" };
            });
            const full = Object.fromEntries(earlier.map((exchange) => [exchange.id, exchange]));
            const remove = oocPrune(full, { id: question.segment, anchorMessageId: null }, ["earlier-0"])!;
            expect(remove).toEqual(["earlier-1"]);
            store.applyChanges({
                chats: [
                    group("k", base, [
                        { op: "meta", set: { oocLog: full } },
                        { op: "meta", merge: { oocLog: { q: question } }, mergeUnset: { oocLog: remove } },
                        complete("New answer"),
                    ]),
                ],
            });
            const extraCondition = { op: "setText", id: "a", text: "Edited message", ifOocUnanswered: "q" };
            store.applyChanges({ chats: [{ ...group("k", base, []), ops: [extraCondition] }] });
            const { oocLog } = chat(store, "k")!.data;
            expect(Object.keys(oocLog!)).toHaveLength(MAX_OOC_EXCHANGES);
            expect(oocLog!["earlier-0"]).toEqual(earlier[0]);
            expect(oocLog!["earlier-1"]).toBeUndefined();
            expect(oocLog!.q).toEqual({ ...question, answer: "New answer" });
            expect(text(store, "k", "a")).toBe("Edited message");
        });

        it("accepts only a full exchange match for recovery and leaves its revision unchanged", () => {
            const store = memoryStore();
            const base = seed(store).chat;
            const winner = { ...question, answer: "", attached: ["earlier-a", "earlier-b"] };
            const revision = store.applyChanges({
                chats: [group("k", base, [{ op: "meta", merge: { oocLog: { q: winner } } }])],
            }).chats[0].revision;
            const reconcile = (exchange: OocExchange, recovery = true) =>
                store.applyChanges({
                    chats: [
                        group("k", revision, [
                            {
                                ...complete(""),
                                merge: { oocLog: { q: exchange } },
                                ...(recovery ? { acceptMatchingOocExchange: true } : {}),
                            },
                        ]),
                    ],
                }).chats[0];
            const reordered = {
                answer: "",
                attached: winner.attached,
                time: winner.time,
                question: winner.question,
                anchorMessageId: winner.anchorMessageId,
                segment: winner.segment,
                id: winner.id,
            };
            expect(reconcile(reordered)).toMatchObject({ revision });
            expect(reconcile(reordered).oocAnswerRefusals).toBeUndefined();
            for (const different of [
                { ...winner, question: "Different question" },
                { ...winner, time: 2 },
                { ...winner, segment: "another" },
                { ...winner, anchorMessageId: "a" },
                { ...winner, attached: [...winner.attached].reverse() },
            ]) {
                expect(reconcile(different)).toMatchObject({ revision, oocAnswerRefusals: ["answered"] });
            }
            expect(reconcile(winner, false)).toMatchObject({ revision, oocAnswerRefusals: ["answered"] });
            expect(chat(store, "k")).toMatchObject({ revision, data: { oocLog: { q: winner } } });
            const invalid = { op: "meta", merge: { oocLog: { q: winner } }, acceptMatchingOocExchange: true };
            expect(() => store.applyChanges({ chats: [{ ...group("k", revision, []), ops: [invalid] }] })).toThrow(
                /ifOocUnanswered/,
            );
        });
    });

    const record = (id: string, text = id) => ({
        call: { id, name: "t", arg: {} },
        response: [{ type: "text", text }],
    });
    const merge = (entries: Record<string, unknown>): ChatOp => ({ op: "meta", merge: { toolCalls: entries } });
    const toolCalls = (store: ResourceStore) =>
        (chat(store, "k")!.data as { toolCalls?: Record<string, unknown> }).toolCalls;
    const current = (store: ResourceStore) => chat(store, "k")!.revision!;

    it("adds entries to the stored map: two writers on the same base keep each other's, the later same-id entry wins, prototype names are plain ids, and a set or unset of the field replaces it", () => {
        const store = memoryStore();
        const tokens = seed(store);
        const first = store.applyChanges({ chats: [group("k", tokens.chat, [merge({ a: record("a") })])] });
        expect(toolCalls(store)).toEqual({ a: record("a") });
        // The second writer still holds the base the first wrote on: a by-id op, it applies.
        const second = store.applyChanges({ chats: [group("k", tokens.chat, [merge({ b: record("b") })])] });
        expect(toolCalls(store)).toEqual({ a: record("a"), b: record("b") });
        expect(second.chats[0].revision).not.toBe(first.chats[0].revision);
        const protoNamed = JSON.parse(
            `{"__proto__": ${JSON.stringify(record("__proto__"))}, "constructor": ${JSON.stringify(record("constructor"))}}`,
        ) as Record<string, unknown>;
        store.applyChanges({
            chats: [group("k", current(store), [merge(protoNamed), merge({ a: record("a", "again") })])],
        });
        const stored = toolCalls(store)!;
        expect(Object.keys(stored).sort()).toEqual(["__proto__", "a", "b", "constructor"]);
        expect(stored.a).toEqual(record("a", "again"));
        expect(Object.getPrototypeOf(stored)).toBe(Object.prototype);
        // A set replaces the whole map; an unset removes it; a merge onto a missing map creates it.
        store.applyChanges({
            chats: [group("k", current(store), [{ op: "meta", set: { toolCalls: { z: record("z") } } }])],
        });
        expect(toolCalls(store)).toEqual({ z: record("z") });
        store.applyChanges({ chats: [group("k", current(store), [{ op: "meta", unset: ["toolCalls"] }])] });
        expect(toolCalls(store)).toBeUndefined();
        store.applyChanges({ chats: [group("k", current(store), [merge({ n: record("n") })])] });
        expect(toolCalls(store)).toEqual({ n: record("n") });
        // The map survives a reopen of the same rows (the stored JSON holds the own entries).
        expect(JSON.parse(JSON.stringify(toolCalls(store)))).toEqual({ n: record("n") });
    });

    it("refuses a malformed entry wherever the chat is written (a merge, a set, a create, a replace) and rolls the batch back", () => {
        const store = memoryStore();
        const tokens = seed(store);
        store.applyChanges({ chats: [group("k", tokens.chat, [merge({ a: record("a") })])] });
        const before = snapshotState(store);
        const writes = store.writeCount();
        const bad = { call: { id: "x", name: "t" }, response: [{ type: "text" }] };
        const entries = "chat.toolCalls entries must be { call: { id, name, arg }, response: [tool content] }";
        rejects(
            () =>
                store.applyChanges({
                    chats: [
                        group("k", current(store), [{ op: "setText", id: "a", text: "changed" }, merge({ x: bad })]),
                    ],
                }),
            `chats[0].ops[1]: ${entries}`,
        );
        rejects(
            () =>
                store.applyChanges({
                    chats: [group("k", current(store), [{ op: "meta", set: { toolCalls: { x: bad } } }])],
                }),
            `chats[0].ops[0]: ${entries}`,
        );
        rejects(
            () =>
                store.applyChanges({
                    chats: [
                        group("n", null, [
                            { op: "create", chat: { name: "N", message: [], toolCalls: { x: bad } } as never },
                        ]),
                    ],
                }),
            `chats[0].ops[0]: ${entries}`,
        );
        rejects(
            () =>
                store.applyChanges({
                    chats: [
                        group("k", current(store), [
                            {
                                op: "replace",
                                chat: { id: "k", name: "K", message: [], toolCalls: { y: record("not-y") } } as never,
                            },
                        ]),
                    ],
                }),
            `chats[0].ops[0]: ${entries}`,
        );
        rejects(
            () => store.applyChanges({ chats: [group("k", current(store), [merge({ a: 5 })])] }),
            `chats[0].ops[0]: ${entries}`,
        );
        expect(snapshotState(store)).toBe(before);
        expect(store.writeCount()).toBe(writes);
        expect(text(store, "k", "a")).toBe("A");
    });
});

describe("lore patches", () => {
    const entry = (comment: string, extra: Partial<loreBook> = {}) =>
        ({ comment, key: comment.toLowerCase(), content: `${comment} text`, mode: "normal", ...extra }) as loreBook;
    const lore = (store: ResourceStore) => chat(store, "k")!.data.localLore;
    type LorePatch = Omit<Extract<ChatOp, { op: "patchLore" }>, "op">;
    const field = "localLore" as const;
    const patch = (store: ResourceStore, base: string, op: LorePatch) =>
        store.applyChanges({ chats: [group("k", base, [{ op: "patchLore", ...op }])] }).chats[0].revision!;

    it("takes a chat without overrides as an empty list, and refuses a second first switch from the same revision", () => {
        const store = memoryStore();
        const base = seed(store).chat;
        const off = (id: string) => ({ entry: entry(id, { id }), off: true });
        patch(store, base, { field: "loreOverrides", order: ["harbor"], set: { harbor: off("harbor") } });
        expect(chat(store, "k")!.data.loreOverrides).toEqual([off("harbor")]);
        expect(() =>
            patch(store, base, { field: "loreOverrides", order: ["cloud"], set: { cloud: off("cloud") } }),
        ).toThrow(ResourceBatchConflictError);
        expect(chat(store, "k")!.data.loreOverrides).toEqual([off("harbor")]);
    });

    it("names stored entries without an id of their own by their content, and keeps them as stored", () => {
        const store = memoryStore();
        const plain = entry("Old");
        const shared = [entry("Gate", { id: "gate" }), entry("", { id: "gate", mode: "child" })];
        const stored = [plain, structuredClone(plain), ...shared];
        const base = store.applyChanges({
            chats: [group("k", seed(store).chat, [{ op: "meta", set: { localLore: stored } }])],
        }).chats[0].revision!;
        const names = loreEntryNames("localLore", stored);
        expect(new Set(names).size).toBe(4);

        const added = entry("Castle", { id: "castle" });
        const edited = { ...plain, id: "old", content: "Edited" };
        const { chats } = store.applyChanges({
            chats: [
                group("k", base, [
                    { op: "patchLore", field: "localLore", order: ["castle", ...names], set: { castle: added } },
                ]),
            ],
        });
        expect(lore(store)).toEqual([added, ...stored]);
        // The first edit names its entry with the id it gives it, and the old name is gone.
        const next = ["castle", "old", ...names.slice(1)];
        patch(store, chats[0].revision!, {
            field: "localLore",
            order: next,
            set: { old: edited },
            remove: [names[0]],
        });
        expect(lore(store)).toEqual([added, edited, stored[1], ...shared]);
        // A device that still knows the unedited entry may not put it back, nor drop the edited one.
        expect(() => patch(store, base, { field: "localLore", order: names.slice(0, 3), remove: [names[3]] })).toThrow(
            ResourceBatchConflictError,
        );
        expect(lore(store)).toEqual([added, edited, stored[1], ...shared]);
    });

    it.each([
        { kind: "an entry", held: entry("Rain", { id: "rain" }) },
        { kind: "an entry without an id of its own", held: entry("Rain") },
    ])("keeps $kind as another writer left it when a device that is behind changes it", ({ held }) => {
        const gate = entry("Gate", { id: "gate" });
        const [name] = loreEntryNames("localLore", [held]);
        const removal = { field, order: ["gate"], remove: [name], expect: { [name]: heldHash(held) } };
        /** The first edit gives an entry an id, so its old name goes and the new one is not stored yet. */
        const edit = (content: string) => {
            const id = held.id ?? content.toLowerCase();
            return {
                field,
                order: [id, "gate"],
                set: { [id]: { ...held, id, content } },
                ...(held.id ? {} : { remove: [name] }),
                expect: { ...(held.id ? {} : { [id]: heldHash(undefined) }), [name]: heldHash(held) },
            };
        };
        const behind = (theirs: LorePatch) => {
            const store = memoryStore();
            const base = store.applyChanges({
                chats: [group("k", seed(store).chat, [{ op: "meta", set: { localLore: [held, gate] } }])],
            }).chats[0].revision!;
            patch(store, base, theirs);
            return { store, base, kept: lore(store) };
        };

        const rewritten = behind(edit("Theirs"));
        expect(rewritten.kept).toMatchObject([{ content: "Theirs" }, gate]);
        for (const mine of [edit("Mine"), removal]) {
            expect(() => patch(rewritten.store, rewritten.base, mine)).toThrow(ResourceBatchConflictError);
            expect(lore(rewritten.store)).toEqual(rewritten.kept);
        }

        const removed = behind(removal);
        expect(removed.kept).toEqual([gate]);
        expect(() => patch(removed.store, removed.base, edit("Mine"))).toThrow(ResourceBatchConflictError);
        // Removing what is gone already changes nothing.
        patch(removed.store, removed.base, removal);
        expect(lore(removed.store)).toEqual([gate]);
    });

    it("takes a change of an entry nobody else changed, one that follows another, and one of a page from before the check", () => {
        const store = memoryStore();
        const [rain, gate] = ["Rain", "Gate"].map((comment) => entry(comment, { id: comment.toLowerCase() }));
        const base = store.applyChanges({
            chats: [group("k", seed(store).chat, [{ op: "meta", set: { localLore: [rain, gate] } }])],
        }).chats[0].revision!;
        const edit = (from: loreBook, content: string) => ({
            field,
            order: ["rain", "gate"],
            set: { [from.id!]: { ...from, content } },
            expect: { [from.id!]: heldHash(from) },
        });
        patch(store, base, edit(rain, "Theirs"));
        const both = [edit(gate, "One"), edit({ ...gate, content: "One" }, "Two")];
        store.applyChanges({
            chats: [
                group(
                    "k",
                    base,
                    both.map((op) => ({ op: "patchLore", ...op })),
                ),
            ],
        });
        expect(lore(store)).toEqual([
            { ...rain, content: "Theirs" },
            { ...gate, content: "Two" },
        ]);
        const { expect: _unnamed, ...older } = edit(rain, "Older page");
        patch(store, base, older);
        expect(lore(store)).toMatchObject([{ content: "Older page" }, { content: "Two" }]);
    });

    it("refuses a set entry under the id of another one", () => {
        const store = memoryStore();
        const base = seed(store).chat;
        const wrong = { castle: entry("Gate", { id: "gate" }) };
        rejects(
            () => patch(store, base, { field: "localLore", order: ["castle"], set: wrong }),
            "chats[0].ops[0]: patchLore set entries must carry their matching lore id",
        );
    });
});

describe("meta list ids", () => {
    const bookmarks = (store: ResourceStore) => chat(store, "k")!.data.bookmarks;
    const change = (store: ResourceStore, base: string, op: Omit<Extract<ChatOp, { op: "meta" }>, "op">) =>
        store.applyChanges({ chats: [group("k", base, [{ op: "meta", ...op }])] }).chats[0];

    it("adds and removes ids on the list as stored, so two devices that hold the same old list keep each other's change", () => {
        const store = memoryStore();
        const base = change(store, seed(store).chat, { set: { bookmarks: ["a", "b"] } }).revision!;
        change(store, base, { listAdd: { bookmarks: ["c", "a"] } });
        expect(bookmarks(store)).toEqual(["a", "b", "c"]);
        expect(change(store, base, { listRemove: { bookmarks: ["b", "gone"] } })).toMatchObject({ stale: true });
        expect(bookmarks(store)).toEqual(["a", "c"]);
        // An id in both ends up in the list. The other halves of the op apply as well.
        change(store, base, {
            listAdd: { bookmarks: ["d", "a", "d"] },
            listRemove: { bookmarks: ["a", "c"] },
            merge: { bookmarkNames: { d: "Dock" } },
        });
        expect(chat(store, "k")!.data).toMatchObject({ bookmarks: ["a", "d"], bookmarkNames: { d: "Dock" } });
    });

    it("starts a missing list with the first id, and leaves a value that is no list to removals as it is", () => {
        const store = memoryStore();
        const base = seed(store).chat;
        change(store, base, { listRemove: { bookmarks: ["a"] } });
        expect(chat(store, "k")!.data).not.toHaveProperty("bookmarks");
        change(store, base, { listAdd: { bookmarks: ["a"] } });
        expect(bookmarks(store)).toEqual(["a"]);
        change(store, chat(store, "k")!.revision!, { set: { bookmarks: "text" } });
        change(store, base, { listRemove: { bookmarks: ["a"] } });
        expect(bookmarks(store)).toBe("text");
    });

    it("refuses ids for another field, malformed ids, and a list the op also sets", () => {
        const store = memoryStore();
        const base = seed(store).chat;
        const refuse = (op: Record<string, unknown>, error: string) =>
            rejects(() => change(store, base, op), `chats[0].ops[0]: ${error}`);
        const shape = "meta.listAdd and meta.listRemove take ids for bookmarks, modules";
        refuse({ listAdd: { suggestMessages: ["a"] } }, shape);
        refuse({ listAdd: ["a"] }, shape);
        refuse({ listRemove: { bookmarks: [1] } }, shape);
        const both = "meta changes the ids of a list it also sets or unsets";
        refuse({ listAdd: { bookmarks: ["a"] }, set: { bookmarks: [] } }, both);
        refuse({ listRemove: { bookmarks: ["a"] }, unset: ["bookmarks"] }, both);
        const conditional = "a conditional meta takes no list ids";
        refuse({ listAdd: { bookmarks: ["a"] }, unset: ["folderId"], expectFolderId: "f" }, conditional);
        refuse({ listAdd: { bookmarks: ["a"] }, memoPins: {} }, conditional);
    });
});

describe("meta mergeUnset and scriptstate merge", () => {
    const record = (id: string, text = id) => ({
        call: { id, name: "t", arg: {} },
        response: [{ type: "text", text }],
    });
    const meta = (store: ResourceStore) => chat(store, "k")!.data as unknown as Record<string, unknown>;
    const current = (store: ResourceStore) => chat(store, "k")!.revision!;

    it("edits a note without comparing 100 variables when no reroll attempt is active", () => {
        const store = memoryStore();
        const variables = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`$v${i}`, `value-${i}`]));
        store.applyChanges({
            ops: [createCharacter("c")],
            chats: [group("k", null, [{ op: "create", chat: { scriptstate: variables, message: [] } as never }])],
        });
        const values = new Set(Object.values(variables));
        const revision = current(store);
        const stringify = vi.spyOn(JSON, "stringify");
        let variableSerializations = 0;
        try {
            store.applyChanges({ chats: [group("k", revision, [{ op: "meta", set: { note: "Edited" } }])] });
            // Storage validation also uses a function replacer, but on whole records. Only
            // variable comparisons serialize these individual values during this note edit.
            variableSerializations = stringify.mock.calls.filter(
                ([value, replacer]) => typeof replacer === "function" && typeof value === "string" && values.has(value),
            ).length;
        } finally {
            stringify.mockRestore();
        }
        expect(variableSerializations).toBe(0);
        expect(meta(store)).toMatchObject({ note: "Edited", scriptstate: variables });
    });

    it("keeps both writers' scriptstate keys, removes one key and keeps the rest on an older revision, adds an id named in both halves, and leaves a non-map field alone for removals", () => {
        const store = memoryStore();
        const base = seed(store).chat;
        // Two writers on the same base, each with its own variable: both keys are stored.
        store.applyChanges({ chats: [group("k", base, [{ op: "meta", merge: { scriptstate: { $a: "1" } } }])] });
        const second = store.applyChanges({
            chats: [group("k", base, [{ op: "meta", merge: { scriptstate: { $b: "2" } } }])],
        }).chats[0];
        expect(second).toMatchObject({ revision: bumped(base, 2), stale: true });
        expect(meta(store).scriptstate).toEqual({ $a: "1", $b: "2" });
        // A removal from the older base: only the named key goes.
        const removed = store.applyChanges({
            chats: [group("k", base, [{ op: "meta", mergeUnset: { scriptstate: ["$a"] } }])],
        }).chats[0];
        expect(removed).toMatchObject({ revision: bumped(base, 3), stale: true });
        expect(meta(store).scriptstate).toEqual({ $b: "2" });
        // Removals go first: an id in both halves ends up added; a missing id is nothing to remove.
        store.applyChanges({
            chats: [
                group("k", base, [
                    {
                        op: "meta",
                        mergeUnset: { scriptstate: ["$b", "$never"] },
                        merge: { scriptstate: { $b: "3", $c: "4" } },
                    },
                ]),
            ],
        });
        expect(meta(store).scriptstate).toEqual({ $b: "3", $c: "4" });
        // Removing the last key leaves an empty map, not an absent field.
        store.applyChanges({
            chats: [group("k", base, [{ op: "meta", mergeUnset: { scriptstate: ["$b", "$c"] } }])],
        });
        expect(meta(store).scriptstate).toEqual({});
        // Removals alone from an absent field leave it absent; from a field that is not a map leave
        // it as it is; entries onto such a field replace it with the map of the entries.
        expect(meta(store)).not.toHaveProperty("GLGlobalVariables");
        store.applyChanges({
            chats: [group("k", base, [{ op: "meta", mergeUnset: { GLGlobalVariables: ["x"] } }])],
        });
        expect(meta(store)).not.toHaveProperty("GLGlobalVariables");
        store.applyChanges({
            chats: [group("k", current(store), [{ op: "meta", set: { GLGlobalVariables: "text" } }])],
        });
        store.applyChanges({
            chats: [group("k", base, [{ op: "meta", mergeUnset: { GLGlobalVariables: ["x"] } }])],
        });
        expect(meta(store).GLGlobalVariables).toBe("text");
        store.applyChanges({
            chats: [
                group("k", base, [
                    { op: "meta", mergeUnset: { GLGlobalVariables: ["x"] }, merge: { GLGlobalVariables: { y: "1" } } },
                ]),
            ],
        });
        expect(meta(store).GLGlobalVariables).toEqual({ y: "1" });
        // The other fields of the chat are untouched throughout.
        expect(meta(store)).toMatchObject({ id: "k", name: "K", note: "", localLore: [], fmIndex: -1 });
        expect(messageIds(store, "k")).toEqual(["a", "b", "c"]);
    });

    it("keeps the OOC toggles two devices set and release from the same older revision, and refuses a value that is no text", () => {
        const store = memoryStore();
        const write = (base: string, op: Omit<Extract<ChatOp, { op: "meta" }>, "op">) =>
            store.applyChanges({ chats: [group("k", base, [{ op: "meta", ...op }])] }).chats[0].revision!;
        const base = write(seed(store).chat, { set: { oocToggles: { mood: "0", style: "1" } } });
        write(base, { merge: { oocToggles: { notes: "Typed on the PC" } } });
        write(base, { merge: { oocToggles: { mood: "1" } } });
        write(base, { mergeUnset: { oocToggles: ["style"] } });
        expect(meta(store).oocToggles).toEqual({ mood: "1", notes: "Typed on the PC" });
        rejects(
            () => write(base, { merge: { oocToggles: { mood: 1 } } }),
            "chats[0].ops[0]: chat.oocToggles must be a plain object with string values",
        );
    });

    it("removes a toolCalls entry, a prototype-named id included, and revalidates what stays; a refused batch leaves the map", () => {
        const store = memoryStore();
        const base = seed(store).chat;
        const protoNamed = JSON.parse(
            `{"__proto__": ${JSON.stringify(record("__proto__"))}, "constructor": ${JSON.stringify(record("constructor"))}}`,
        ) as Record<string, unknown>;
        store.applyChanges({
            chats: [group("k", base, [{ op: "meta", merge: { toolCalls: { a: record("a"), ...protoNamed } } }])],
        });
        expect(Object.keys(meta(store).toolCalls as object).sort()).toEqual(["__proto__", "a", "constructor"]);
        store.applyChanges({
            chats: [group("k", base, [{ op: "meta", mergeUnset: { toolCalls: ["__proto__", "a"] } }])],
        });
        const stored = meta(store).toolCalls as Record<string, unknown>;
        expect(Object.keys(stored)).toEqual(["constructor"]);
        expect(stored.constructor).toEqual(record("constructor"));
        expect(Object.getPrototypeOf(stored)).toBe(Object.prototype);
        // The remaining map is validated as a whole: a malformed entry added beside a removal is refused
        // and the batch rolled back, the removal included.
        const state = snapshotState(store);
        const writes = store.writeCount();
        rejects(
            () =>
                store.applyChanges({
                    chats: [
                        group("k", base, [
                            {
                                op: "meta",
                                mergeUnset: { toolCalls: ["constructor"] },
                                merge: {
                                    toolCalls: { x: { call: { id: "x", name: "t" }, response: [{ type: "text" }] } },
                                },
                            },
                        ]),
                    ],
                }),
            "chats[0].ops[0]: chat.toolCalls entries must be { call: { id, name, arg }, response: [tool content] }",
        );
        expect(snapshotState(store)).toBe(state);
        expect(store.writeCount()).toBe(writes);
    });

    it("publishes a removal-only meta op with the whole metadata in the feed patch", () => {
        const feed = createChangeFeed();
        const store = createResourceStore({ file: ":memory:", kinds, feed });
        stores.push(store);
        const events: Extract<ChangeFeedEvent, { type: "change" }>[] = [];
        feed.subscribe((event) => {
            if (event.type === "change") events.push(event);
        });
        const base = seed(store).chat;
        const storedBase = store.applyChanges({
            chats: [group("k", base, [{ op: "meta", merge: { scriptstate: { $a: "1", $b: "2" } } }])],
        }).chats[0].revision!;
        const removed = store.applyChanges({
            chats: [group("k", base, [{ op: "meta", mergeUnset: { scriptstate: ["$a"] } }])],
        }).chats[0];
        expect(events.at(-1)!.changes.chats).toEqual([
            {
                characterId: "c",
                id: "k",
                revision: removed.revision,
                trashedAt: null,
                // `scriptstate` is outside the summary: unchanged since the stored base.
                summaryBase: storedBase,
                patch: {
                    baseRevision: storedBase,
                    count: 3,
                    meta: { id: "k", name: "K", note: "", localLore: [], fmIndex: -1, scriptstate: { $b: "2" } },
                },
            },
        ]);
    });
});

describe("changes that name the value they replace", () => {
    /** A `meta` set of one field, made on a copy that held `from`. */
    const change = (field: string, from: unknown, value: unknown): ChatOp => ({
        op: "meta",
        set: { [field]: value },
        expect: { [field]: heldHash(from) },
    });

    it.each(["note", "name"] as const)("refuses the whole group when another writer changed the %s first", (field) => {
        const store = memoryStore();
        const base = seed(store).chat;
        const held = chat(store, "k")!.data[field];
        store.applyChanges({ chats: [group("k", base, [change(field, held, "Newer")])] });
        const before = snapshotState(store);
        const behind: ChatOp[][] = [
            [{ op: "setText", id: "a", text: "Sent along" }, change(field, held, "Older")],
            // Also beside a write that makes the store read the metadata whole.
            [
                { op: "patchLore", field: "localLore", order: [] },
                { op: "meta", unset: [field], expect: { [field]: heldHash(held) } },
            ],
        ];
        for (const ops of behind) {
            expect(() => store.applyChanges({ chats: [group("k", base, ops)] })).toThrow(ResourceBatchConflictError);
            expect(snapshotState(store)).toBe(before);
        }
    });

    it("takes edits that follow each other in one group, and answers a resend of it after a newer note", () => {
        const store = memoryStore();
        const base = seed(store).chat;
        const edits = {
            ...group("k", base, [change("note", undefined, "One"), change("note", "One", "Two")]),
            groupId: "two-edits",
        };
        const receipt = store.applyChanges({ chats: [edits] }).chats[0];
        expect(chat(store, "k")!.data.note).toBe("Two");
        store.applyChanges({ chats: [group("k", base, [change("note", "Two", "Newer")])] });
        expect(store.applyChanges({ chats: [{ ...edits, retry: true }] }).chats[0]).toEqual(receipt);
        expect(chat(store, "k")!.data.note).toBe("Newer");
    });

    it("takes a change that names no value, as a page from before the check sends it", () => {
        const store = memoryStore();
        const base = seed(store).chat;
        store.applyChanges({ chats: [group("k", base, [change("note", "", "Newer")])] });
        store.applyChanges({ chats: [group("k", base, [{ op: "meta", set: { note: "Older page" } }])] });
        expect(chat(store, "k")!.data.note).toBe("Older page");
        // A hash for a field the change leaves alone is no condition.
        store.applyChanges({
            chats: [
                group("k", base, [{ op: "meta", set: { name: "Renamed" }, expect: { note: heldHash("Another") } }]),
            ],
        });
        expect(chat(store, "k")!.data.name).toBe("Renamed");
    });

    it.each([
        "note",
        "name",
        "summary list",
        "memo",
        "lore entry",
        "lore entry without an id",
        "removed note",
    ] as const)("takes the same change of a %s from a second writer that has not seen the first", (kind) => {
        const memo = (text: string) => ({ text, createdAt: 1, updatedAt: 1 });
        const list = (text: string) => ({ summaries: [{ text, chatMemos: ["a"], isImportant: false }] });
        const lore = (content: string, id?: string) => ({
            ...(id ? { id } : {}),
            key: "",
            secondkey: "",
            insertorder: 100,
            comment: "L",
            content,
            mode: "normal",
            alwaysActive: true,
            selective: false,
        });
        const named = (content: string) => loreEntryNames("localLore", [lore(content)])[0];
        const edits: Record<typeof kind, ChatOp> = {
            note: change("note", "Old", "New"),
            name: change("name", "Old", "New"),
            "summary list": change("hypaV3Data", list("Old"), list("New")),
            memo: {
                op: "meta",
                merge: { memos: { plot: memo("New") } },
                expectMemos: { plot: heldHash(memo("Old")) },
            },
            "lore entry": {
                op: "patchLore",
                field: "localLore",
                order: ["l"],
                set: { l: lore("New", "l") as never },
                expect: { l: heldHash(lore("Old", "l")) },
            },
            // As a plugin rewrites one: the editor would give it an id of its own on each device.
            "lore entry without an id": {
                op: "patchLore",
                field: "localLore",
                order: [named("New")],
                set: { [named("New")]: lore("New") as never },
                remove: [named("Old")],
                expect: { [named("New")]: heldHash(undefined), [named("Old")]: heldHash(lore("Old")) },
            },
            "removed note": { op: "meta", unset: ["note"], expect: { note: heldHash("Old") } },
        };
        const store = memoryStore();
        const base = seed(store).chat;
        const apply = (...ops: ChatOp[]) => store.applyChanges({ chats: [group("k", base, ops)] });
        const set = { note: "Old", name: "Old", memoryMode: "hypaV3", hypaV3Data: list("Old") };
        const localLore = [lore("Old", kind === "lore entry" ? "l" : undefined)];
        apply({ op: "meta", set: { ...set, memos: { plot: memo("Old") }, localLore } } as ChatOp);
        apply(edits[kind]);
        const { message, ...changed } = chat(store, "k")!.data;

        apply({ op: "setText", id: "a", text: "Sent along" }, edits[kind]);
        const after = chat(store, "k")!.data;
        expect(after).toEqual({ ...changed, message: after.message });
        expect(after.message.map(({ data }) => data)).toEqual(["Sent along", ...message.slice(1).map((m) => m.data)]);
    });

    it("refuses a memo another writer changed or removed first, and takes changes of other memos", () => {
        const memo = (text: string) => ({ text, createdAt: 1, updatedAt: 1 });
        const save = (id: string, from: unknown, text: string): ChatOp => ({
            op: "meta",
            merge: { memos: { [id]: memo(text) } },
            expectMemos: { [id]: heldHash(from) },
        });
        const remove = (id: string, from: unknown): ChatOp => ({
            op: "meta",
            mergeUnset: { memos: [id] },
            expectMemos: { [id]: heldHash(from) },
        });
        const store = memoryStore();
        const base = seed(store).chat;
        const apply = (...ops: ChatOp[]) => store.applyChanges({ chats: [group("k", base, ops)] });
        const memos = () => chat(store, "k")!.data.memos;
        apply(save("plot", undefined, "Plot"), save("cast", undefined, "Cast"), save("place", undefined, "Place"));
        apply({ op: "meta", memoPins: { plot: true } }, remove("place", memo("Place")));
        const kept = { plot: { ...memo("Plot"), pinned: true }, cast: memo("Cast") };

        // Changed (a pin counts, since a save writes the whole memo), added under the same id, and gone.
        for (const op of [
            save("plot", memo("Plot"), "Mine"),
            remove("plot", memo("Plot")),
            save("cast", undefined, "Mine"),
            save("place", memo("Place"), "Mine"),
        ]) {
            expect(() => apply(op)).toThrow(ResourceBatchConflictError);
            expect(memos()).toEqual(kept);
        }
        // Removing one that is already gone, another memo, and one written twice in a group.
        apply(remove("place", memo("Place")), save("cast", memo("Cast"), "One"), save("cast", memo("One"), "Two"));
        expect(memos()).toEqual({ ...kept, cast: memo("Two") });
        // A page from before the check names nothing.
        apply({ op: "meta", merge: { memos: { cast: memo("Older page") } } });
        expect(memos()).toEqual({ ...kept, cast: memo("Older page") });
    });

    it("refuses a summary list made from an older one, and takes it when a reply only rewrote the metrics", () => {
        const list = (text: string) => ({ summaries: [{ text, chatMemos: ["a"], isImportant: false }] });
        const metrics = (chosen: number[]) => ({
            metrics: {
                lastImportantSummaries: chosen,
                lastRecentSummaries: [],
                lastSimilarSummaries: [],
                lastRandomSummaries: [],
            },
        });
        const store = memoryStore();
        const base = seed(store).chat;
        const apply = (op: Omit<Extract<ChatOp, { op: "meta" }>, "op">) =>
            store.applyChanges({ chats: [group("k", base, [{ op: "meta", ...op }])] });
        const memory = () => chat(store, "k")!.data.hypaV3Data;
        apply({ set: { memoryMode: "hypaV3", hypaV3Data: { ...list("First"), ...metrics([]) } } });
        // What a page holds that has seen neither the reply nor the other writer.
        const seen = { hypaV3Data: heldHash(list("First")) };

        apply({ set: { hypaV3Data: { ...list("First"), ...metrics([0]) } } });
        apply({ set: { hypaV3Data: { ...list("Second"), ...metrics([]) } }, expect: seen });
        expect(memory()).toEqual({ ...list("Second"), ...metrics([]) });

        for (const op of [{ set: { hypaV3Data: list("Older") } }, { unset: ["hypaV3Data"] }]) {
            expect(() => apply({ ...op, expect: seen })).toThrow(ResourceBatchConflictError);
            expect(memory()).toEqual({ ...list("Second"), ...metrics([]) });
        }
        // A page from before the check names nothing.
        apply({ set: { hypaV3Data: list("Older page") } });
        expect(memory()).toEqual(list("Older page"));
    });

    it("refuses one toggle of a chat whose own toggles another writer turned off, and takes one beside theirs", () => {
        const store = memoryStore();
        const base = seed(store).chat;
        const apply = (op: Omit<Extract<ChatOp, { op: "meta" }>, "op">) =>
            store.applyChanges({ chats: [group("k", base, [{ op: "meta", ...op }])] });
        const toggles = () => chat(store, "k")!.data.oocToggles;
        const seen = { oocToggles: heldHash({}) };
        apply({ set: { oocToggles: { mood: "0" } } });
        apply({ merge: { oocToggles: { notes: "Theirs" } } });
        apply({ merge: { oocToggles: { mood: "1" } }, expect: seen });
        expect(toggles()).toEqual({ mood: "1", notes: "Theirs" });

        apply({ unset: ["oocToggles"] });
        expect(() => apply({ merge: { oocToggles: { mood: "0" } }, expect: seen })).toThrow(ResourceBatchConflictError);
        expect(toggles()).toBeUndefined();
        // Releasing a toggle makes no new map.
        apply({ mergeUnset: { oocToggles: ["mood"] } });
        expect(toggles()).toBeUndefined();
    });

    it("refuses an expectation that is no map of hashes", () => {
        const store = memoryStore();
        const base = seed(store).chat;
        for (const expect of [["note"], { note: 1 }, "note"])
            rejects(
                () =>
                    store.applyChanges({
                        chats: [group("k", base, [{ op: "meta", set: { note: "New" }, expect } as never])],
                    }),
                "chats[0].ops[0]: meta.expect must map names to hashes",
            );
    });
});

describe("targeted metadata writes", () => {
    it("pins and unpins the current memo without overwriting newer text or recreating a removed memo", () => {
        const store = memoryStore();
        const base = seed(store).chat;
        const memo = { text: "Original", createdAt: 1, updatedAt: 1 };
        store.applyChanges({ chats: [group("k", base, [{ op: "meta", merge: { memos: { note: memo } } }])] });
        const stale = chat(store, "k")!.revision;
        const newer = { ...memo, text: "Newer text", updatedAt: 2 };
        store.applyChanges({ chats: [group("k", stale, [{ op: "meta", merge: { memos: { note: newer } } }])] });
        store.applyChanges({ chats: [group("k", stale, [{ op: "meta", memoPins: { note: true } }])] });
        expect(chat(store, "k")!.data.memos).toEqual({ note: { ...newer, pinned: true } });
        store.applyChanges({ chats: [group("k", stale, [{ op: "meta", memoPins: { note: false } }])] });
        expect(chat(store, "k")!.data.memos).toEqual({ note: newer });
        store.applyChanges({ chats: [group("k", stale, [{ op: "meta", mergeUnset: { memos: ["note"] } }])] });
        store.applyChanges({ chats: [group("k", stale, [{ op: "meta", memoPins: { note: true } }])] });
        expect(chat(store, "k")!.data.memos).toEqual({});
    });

    it("unsets only the deleted folder assignment, preserving a concurrent move to another folder", () => {
        const store = memoryStore();
        const base = seed(store).chat;
        store.applyChanges({ chats: [group("k", base, [{ op: "meta", set: { folderId: "A" } }])] });
        const stale = chat(store, "k")!.revision;
        store.applyChanges({ chats: [group("k", stale, [{ op: "meta", set: { folderId: "B" } }])] });
        store.applyChanges({ chats: [group("k", stale, [{ op: "meta", unset: ["folderId"], expectFolderId: "A" }])] });
        expect(chat(store, "k")!.data.folderId).toBe("B");
        store.applyChanges({ chats: [group("k", stale, [{ op: "meta", unset: ["folderId"], expectFolderId: "B" }])] });
        expect(chat(store, "k")!.data).not.toHaveProperty("folderId");
    });

    it("carries normalized values through chained meta operations in one group", () => {
        const store = memoryStore();
        const base = seed(store).chat;
        store.applyChanges({
            chats: [
                group("k", base, [
                    { op: "meta", set: { note: "one", pinned: true, folderId: "new" } },
                    { op: "meta", expectFolderId: "new", unset: ["folderId"] },
                ]),
            ],
        });
        const saved = chat(store, "k")!.data;
        expect(saved).toMatchObject({ note: "one", pinned: true });
        expect(saved).not.toHaveProperty("folderId");
    });

    it("prunes earlier OOC exchanges only when the conditional answer wins", () => {
        const store = memoryStore();
        const base = seed(store).chat;
        const question = { id: "q", segment: "s", anchorMessageId: null, question: "Why?", time: 2 };
        const old = { ...question, id: "old", time: 1, answer: "Saved" };
        store.applyChanges({ chats: [group("k", base, [{ op: "meta", merge: { oocLog: { q: question, old } } }])] });
        const answer: ChatOp = {
            op: "meta",
            ifOocUnanswered: "q",
            merge: { oocLog: { q: { ...question, answer: "Done" } } },
            mergeUnset: { oocLog: ["old"] },
        };
        store.applyChanges({ chats: [group("k", base, [answer])] });
        expect(chat(store, "k")!.data.oocLog).toEqual({ q: { ...question, answer: "Done" } });
        store.applyChanges({ chats: [group("k", base, [{ op: "meta", merge: { oocLog: { old } } }])] });
        const refused = store.applyChanges({ chats: [group("k", base, [answer])] });
        expect(refused.chats[0].oocAnswerRefusals).toEqual(["answered"]);
        expect(chat(store, "k")!.data.oocLog!.old).toEqual(old);
    });

    it("refuses __proto__ in meta patches and strips own __proto__ on create and replace without prototype pollution", () => {
        const store = memoryStore();
        store.applyChanges({ ops: [createCharacter("c")] });
        const rawCreate = JSON.parse('{"__proto__":{"name":99,"polluted":true},"note":"initial"}') as never;
        const created = store.applyChanges({
            chats: [group("k", null, [{ op: "create", chat: rawCreate }])],
        }).chats[0].revision!;
        const afterCreate = chat(store, "k")!.data;
        expect(Object.hasOwn(afterCreate, "__proto__")).toBe(false);
        expect(({} as Record<string, unknown>).polluted).toBeUndefined();
        expect(afterCreate).toMatchObject({ id: "k", name: "", note: "initial", localLore: [], fmIndex: -1 });

        const rawSet = JSON.parse('{"__proto__":{"polluted":true}}') as Record<string, unknown>;
        expect(() => store.applyChanges({ chats: [group("k", created, [{ op: "meta", set: rawSet }])] })).toThrow(
            /chat meta cannot change __proto__/,
        );
        expect(() =>
            store.applyChanges({ chats: [group("k", created, [{ op: "meta", unset: ["__proto__"] }])] }),
        ).toThrow(/chat meta cannot change __proto__/);

        const rawReplace = JSON.parse('{"__proto__":{"fmIndex":"bad","polluted":true},"name":"replaced"}') as never;
        store.applyChanges({
            chats: [group("k", created, [{ op: "replace", chat: rawReplace }])],
        });
        const afterReplace = chat(store, "k")!.data;
        expect(Object.hasOwn(afterReplace, "__proto__")).toBe(false);
        expect(({} as Record<string, unknown>).polluted).toBeUndefined();
        expect(afterReplace).toMatchObject({ id: "k", name: "replaced", note: "", localLore: [], fmIndex: -1 });
    });
});
