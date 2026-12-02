// @vitest-environment node
import { describe, expect, it, onTestFinished } from "vitest";
import type { ResourceBatchResult, ResourceReadRefsResult } from "../../../shared/resources.ts";
import type { ChatOp } from "../../../shared/chats.ts";
import { textHash } from "../../../shared/textHash.ts";
import { ResourceBatchConflictError } from "../data/resourceStore.ts";
import { chat, group, memoryStore, registerChatStoreHooks, seed } from "./chatStoreHarness.ts";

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
});
