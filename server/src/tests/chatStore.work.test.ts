// @vitest-environment node
import { DatabaseSync, StatementSync } from "node:sqlite";
import { afterEach, expect, it, vi } from "vitest";
import { chat, group, memoryStore, registerChatStoreHooks, seed } from "./chatStoreHarness.ts";

registerChatStoreHooks();
afterEach(() => vi.restoreAllMocks());

function metadataReads() {
    const get = vi.spyOn(StatementSync.prototype, "get");
    const all = vi.spyOn(StatementSync.prototype, "all");
    return () =>
        [...get.mock.contexts, ...all.mock.contexts]
            .map((statement) => (statement as StatementSync).sourceSQL)
            .filter((sql) => /\bmeta\b/i.test(sql) && !sql.includes("octet_length"));
}

it("reads the targeted fields once and carries normalized values through the group's operations", () => {
    const store = memoryStore();
    const base = seed(store).chat;
    const reads = metadataReads();
    store.applyChanges({
        chats: [
            group("k", base, [
                { op: "meta", set: { note: "one", pinned: true, folderId: "new" } },
                { op: "meta", expectFolderId: "new", unset: ["folderId"] },
            ]),
        ],
    });
    expect(reads().filter((sql) => /json_|->/.test(sql))).toHaveLength(1);
    const saved = chat(store, "k")!.data;
    expect(saved).toMatchObject({ note: "one", pinned: true });
    expect(saved).not.toHaveProperty("folderId");
});

it("reads the original chat metadata once for a lore patch", () => {
    const store = memoryStore();
    const base = seed(store).chat;
    const reads = metadataReads();
    store.applyChanges({
        chats: [group("k", base, [{ op: "patchLore", field: "localLore", order: ["a"], set: { a: { id: "a" } } }])],
    });
    expect(reads()).toHaveLength(1);
    expect(chat(store, "k")!.data.localLore).toEqual([{ id: "a" }]);
});

it("refuses a missing candidate without fetching metadata", () => {
    const store = memoryStore();
    const base = seed(store).chat;
    const reads = metadataReads();
    const answer = store.applyChanges({
        chats: [
            group("k", base, [
                {
                    op: "selectCandidate",
                    messageId: "missing",
                    candidateId: "absent",
                    expect: { candidatesRevision: 0 },
                },
            ]),
        ],
    });
    expect(answer.chats[0]).toMatchObject({ revision: base, selections: ["refused"] });
    expect(reads()).toHaveLength(0);
});

it("keeps untouched tool calls out of a single-entry merge", () => {
    const store = memoryStore();
    const record = (id: string, text: string) => ({
        call: { id, name: "t", arg: {} },
        response: [{ type: "text", text }],
    });
    const calls = Object.fromEntries(
        Array.from({ length: 20 }, (_, i) => [`call-${i}`, record(`call-${i}`, "x".repeat(1024))]),
    );
    const base = store.applyChanges({
        chats: [group("k", seed(store).chat, [{ op: "meta", set: { toolCalls: calls } }])],
    }).chats[0].revision;
    const next = record("call-0", "updated");
    const stringify = vi.spyOn(JSON, "stringify");
    const run = vi.spyOn(StatementSync.prototype, "run");
    store.applyChanges({ chats: [group("k", base, [{ op: "meta", merge: { toolCalls: { "call-0": next } } }])] });
    const untouched = stringify.mock.calls.filter(
        ([value]) => value?.call?.name === "t" && value.call.id !== "call-0",
    ).length;
    const writes = run.mock.calls
        .flat()
        .filter((value) => typeof value === "string" && value.includes("call-19")).length;
    expect({ untouched, writes }).toEqual({ untouched: 0, writes: 0 });
    expect(chat(store, "k")!.data.toolCalls).toEqual({ ...calls, "call-0": next });
});

it("reuses prepared statements across repeated windows, row reads and metadata edits", () => {
    const store = memoryStore();
    seed(store);
    function run() {
        const ref = { characterId: "c", id: "k", revision: store.chatRevision("c", "k")! };
        store.readRefsWithinBudget(
            [],
            {
                chatWindows: [{ ...ref, messageId: "b", omitHeavyMeta: true }],
                chatRows: [{ ...ref, messageIds: ["a"], meta: ["note"] }],
            },
            10000,
        );
        store.applyChanges({ chats: [group("k", ref.revision, [{ op: "meta", set: { note: "same" } }])] });
    }
    run();
    const statements = vi.spyOn(DatabaseSync.prototype, "prepare");
    run();
    expect(statements.mock.calls.filter(([sql]) => /\b(chats|chatMetadata|messages)\b/.test(sql))).toHaveLength(0);
});
