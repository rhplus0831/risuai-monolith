// @vitest-environment node
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import type { ResourceBatchResult, ResourceReadRefsResult } from "../../../shared/resources.ts";
import type { ChatOp } from "../../../shared/chats.ts";
import type { Message } from "../../../shared/database.ts";
import { textHash } from "../../../shared/textHash.ts";
import { ResourceBatchConflictError } from "../data/resourceStore.ts";
import { chat, fileStore, group, memoryStore, registerChatStoreHooks, seed, tempDir } from "./chatStoreHarness.ts";

import { createResourceTestClient } from "./testSupport.ts";

registerChatStoreHooks();

describe("manual text expectations", () => {
    it("returns HTTP 409 for a stale text hash even when the replacement has the same length", async () => {
        const client = await createResourceTestClient();
        onTestFinished(() => client.close());
        await client.create("characters", "c", { chaId: "c", name: "Character" });
        const created = await client.json("/api/resources/batch", {
            chats: [
                group("k", null, [
                    {
                        op: "create",
                        chat: {
                            message: [{ role: "char", chatId: "r", data: "old" }],
                        } as never,
                    },
                ]),
            ],
        });
        expect(created.status).toBe(200);
        const base = ((await created.json()) as ResourceBatchResult).chats![0].revision;
        expect(
            (
                await client.json("/api/resources/batch", {
                    chats: [group("k", base, [{ op: "setText", id: "r", text: "new" }])],
                })
            ).status,
        ).toBe(200);
        for (const edit of [
            { op: "setText", id: "r", text: "manual", expectBaseLength: 3, expectBaseHash: textHash("old") },
            {
                op: "patchText",
                id: "r",
                start: 0,
                deleteCount: 3,
                insert: "manual",
                baseLength: 3,
                baseHash: textHash("old"),
            },
        ]) {
            const response = await client.json("/api/resources/batch", {
                chats: [{ characterId: "c", chatId: "k", baseRevision: base, ops: [edit] }],
            });
            expect(response.status).toBe(409);
            expect(await response.json()).toMatchObject({ error: "Revision conflict" });
        }
        const read = await client.json("/api/resources/read", { chats: [{ characterId: "c", id: "k" }] });
        expect(((await read.json()) as ResourceReadRefsResult).chats?.[0].data?.message[0].data).toBe("new");
    });

    it.each(["setText", "patchText"] as const)("refuses stale %s after Continue without changing any fields", (op) => {
        const store = memoryStore();
        const base = seed(store).chat;
        store.applyChanges({
            chats: [
                group("k", base, [
                    { op: "begin", id: "c", generationId: "continue" },
                    {
                        op: "setText",
                        id: "c",
                        text: "Continued reply",
                        generation: { id: "continue", seq: 1, final: true },
                    },
                ]),
            ],
        });
        const before = chat(store, "k");
        const edit: ChatOp =
            op === "setText"
                ? { op, id: "c", text: "Manual edit", expectBaseLength: 1, expectBaseHash: textHash("C") }
                : {
                      op,
                      id: "c",
                      start: 0,
                      deleteCount: 1,
                      insert: "Manual edit",
                      baseLength: 1,
                      baseHash: textHash("C"),
                  };
        expect(() => store.applyChanges({ chats: [group("k", base, [edit])] })).toThrow(ResourceBatchConflictError);
        expect(chat(store, "k")).toEqual(before);
    });

    it.each(["setText", "patchText"] as const)(
        "fences %s on both candidate identity and revision even when text is identical",
        (op) => {
            const store = memoryStore();
            const base = seed(store).chat;
            store.applyChanges({
                chats: [
                    group("k", base, [
                        {
                            op: "setMessage",
                            message: {
                                role: "char",
                                chatId: "c",
                                data: "C",
                                selected: 0,
                                candidates: [
                                    { id: "first", data: "C" },
                                    { id: "second", data: "C" },
                                ],
                            },
                        },
                    ]),
                ],
            });
            const revision = chat(store, "k")!.data.message[2].candidatesRevision!;
            const edit: ChatOp =
                op === "setText"
                    ? { op, id: "c", text: "Manual edit" }
                    : {
                          op,
                          id: "c",
                          start: 0,
                          deleteCount: 1,
                          insert: "Manual edit",
                          baseLength: 1,
                          baseHash: textHash("C"),
                      };
            for (const expectation of [{ expectCandidateId: "second" }, { expectCandidatesRevision: revision - 1 }]) {
                expect(() => store.applyChanges({ chats: [group("k", base, [{ ...edit, ...expectation }])] })).toThrow(
                    ResourceBatchConflictError,
                );
            }
            store.applyChanges({
                chats: [
                    group("k", base, [
                        {
                            ...edit,
                            expectBaseLength: 1,
                            expectBaseHash: textHash("C"),
                            expectCandidateId: "first",
                            expectCandidatesRevision: revision,
                        },
                    ]),
                ],
            });
            expect(chat(store, "k")!.data.message[2].data).toBe("Manual edit");
        },
    );

    it.each(["setText", "patchMessage"] as const)(
        "takes a %s that asks for the text another writer already stored, with the rest of its group",
        (op) => {
            const store = memoryStore();
            const base = seed(store).chat;
            const seen = { expectBaseLength: 1, expectBaseHash: textHash("C") };
            const edit: ChatOp =
                op === "setText"
                    ? { op, id: "c", text: "Rewritten", expectCandidateId: null, ...seen }
                    : { op, id: "c", set: { data: "Rewritten" }, ...seen };
            store.applyChanges({ chats: [group("k", base, [edit])] });
            store.applyChanges({ chats: [group("k", base, [{ op: "meta", set: { note: "Sent along" } }, edit])] });
            expect(chat(store, "k")!.data.message[2].data).toBe("Rewritten");
            expect(chat(store, "k")!.data.note).toBe("Sent along");
        },
    );

    it("refuses a field patch of the stored text whose rerolls would drop one added since", () => {
        const store = memoryStore();
        const base = seed(store).chat;
        const rerolls = (...texts: string[]) => texts.map((data) => ({ id: data, data }));
        const patch: ChatOp = {
            op: "patchMessage",
            id: "c",
            set: { data: "Rewritten", candidates: rerolls("Rewritten", "Second"), selected: 0 },
            expectBaseLength: 1,
            expectBaseHash: textHash("C"),
        };
        const apply = (...ops: ChatOp[]) => store.applyChanges({ chats: [group("k", base, ops)] });
        apply(patch);
        // The same patch from another device changes nothing until a reroll joins the list.
        apply(patch);
        const candidates = rerolls("Rewritten", "Second", "Third");
        apply({ op: "patchMessage", id: "c", set: { candidates } });
        expect(() => apply(patch)).toThrow(ResourceBatchConflictError);
        expect(chat(store, "k")!.data.message[2]).toMatchObject({ data: "Rewritten", candidates, selected: 0 });
    });

    it("refuses a field patch whose text replaces another one than its writer saw, and takes one of other fields", () => {
        const store = memoryStore();
        const base = seed(store).chat;
        const patch = (set: Partial<Message>, held: string): ChatOp => ({
            op: "patchMessage",
            id: "c",
            set,
            ...(set.data === undefined ? {} : { expectBaseLength: held.length, expectBaseHash: textHash(held) }),
        });
        const apply = (...ops: ChatOp[]) => store.applyChanges({ chats: [group("k", base, ops)] });
        apply({ op: "setText", id: "c", text: "Edited elsewhere" });
        const before = chat(store, "k");
        expect(() => apply(patch({ name: "Sent along" }, "C"), patch({ data: "Rewritten" }, "C"))).toThrow(
            ResourceBatchConflictError,
        );
        expect(chat(store, "k")).toEqual(before);
        apply(
            patch({ name: "Plugin" }, "C"),
            patch({ data: "Rewritten" }, "Edited elsewhere"),
            patch({ data: "Rewritten again", disabled: true }, "Rewritten"),
        );
        expect(chat(store, "k")!.data.message[2]).toMatchObject({
            data: "Rewritten again",
            name: "Plugin",
            disabled: true,
        });
    });

    it.each(["remove", "setText"] as const)(
        "takes a %s made on a message as it was read, without stored rerolls that a read leaves out as invalid",
        (op) => {
            const dir = tempDir();
            const first = fileStore(dir);
            const base = seed(first).chat;
            first.close();
            // No write accepts a single reroll, but a row can come from another version of the server.
            const db = new DatabaseSync(path.join(dir, "live.sqlite"));
            const rerolls = JSON.stringify([{ id: "only", data: "C" }]);
            db.prepare("UPDATE messages SET data = json_set(data, '$.candidates', json(?)) WHERE id = 'c'").run(
                rerolls,
            );
            db.close();
            const store = fileStore(dir);
            const [, , read] = chat(store, "k")!.data.message;
            expect(read).toEqual({ role: "user", data: "C", chatId: "c" });

            const seen = { expectBaseLength: 1, expectBaseHash: textHash("C"), expectCandidateId: null };
            const edit: ChatOp =
                op === "remove" ? { op, ids: ["c"], ...seen } : { op, id: "c", text: "Edited", ...seen };
            store.applyChanges({ chats: [group("k", base, [edit])] });
            expect(chat(store, "k")!.data.message.map(({ data }) => data)).toEqual(
                op === "remove" ? ["A", "B"] : ["A", "B", "Edited"],
            );
        },
    );

    it.each(["edit", "reroll", "switch back to the first of its rerolls"])(
        "keeps a message whose delete was made before its latest %s",
        (change) => {
            const store = memoryStore();
            const base = seed(store).chat;
            const read = () => chat(store, "k")!.data.message.find((message) => message.chatId === "c")!;
            const apply = (op: ChatOp) => store.applyChanges({ chats: [group("k", base, [op])] });
            /** A delete of the message as the sender held it. */
            const remove = ({ data, candidates, selected }: Message): ChatOp => ({
                op: "remove",
                ids: ["c"],
                expectBaseLength: data.length,
                expectBaseHash: textHash(data),
                expectCandidateId: candidates?.[selected!].id ?? null,
            });
            const seen = read();
            const rerolled = [seen.data, "Second"].map((data, index) => ({ id: `reroll-${index}`, data }));
            const selected = change === "reroll" ? 1 : 0;
            const set = { data: rerolled[selected].data, candidates: rerolled, selected };
            apply(
                change === "edit"
                    ? { op: "setText", id: "c", text: "Corrected" }
                    : { op: "patchMessage", id: "c", set },
            );
            const before = chat(store, "k")!;

            const behind: ChatOp[] = [{ op: "meta", set: { note: "Sent along" } }, remove(seen)];
            expect(() => store.applyChanges({ chats: [group("k", base, behind)] })).toThrow(ResourceBatchConflictError);
            expect(chat(store, "k")).toEqual(before);
            // The message as it is now can be deleted, and a delete that finds nothing changes nothing.
            apply(remove(read()));
            const removed = chat(store, "k")!.data.message;
            expect(removed.map((message) => message.chatId)).toEqual(["a", "b"]);
            apply(remove(seen));
            expect(chat(store, "k")!.data.message).toEqual(removed);
        },
    );
});
