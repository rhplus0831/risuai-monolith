import { observeMessagePositions } from "./observeMessagePositions";
import { expectNoChatWork } from "./expectNoChatWork";
import { expectedMetaEdit } from "./expectedMetaEdit";
import { expectedRemoval, expectedTextPatch } from "./expectedTextEdit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MessageTranslation } from "../../../../shared/database.ts";
import { translationSourceHash } from "../../../../shared/translation/hash.ts";
import { storedTranslation } from "../../../../shared/translation/messageTranslation.ts";
import { SMALL_FEED_PATCH_BYTES } from "../../../../shared/resources.ts";
import { textHash } from "../../../../shared/textHash.ts";
import { StoreBackedServer } from "./storeBackedServer";
import {
    setupChatStoreTests,
    boot,
    clone,
    ids,
    m,
    texts,
    type ChatModule,
    type ServerHolder,
} from "./chatStoreHarness";

// The chat mutation module (`chatStore.svelte.ts`) on a fresh module graph per test, against the real
// server store in memory. Covers streaming message identity and frame updates, map and field
// merges, translations, and message positions.

const serverHolder = vi.hoisted<ServerHolder>(() => ({ current: null }));

vi.mock("../serverAuth", async () =>
    (await import("./chatStoreDependencyMocks")).createChatStoreAuthMock(serverHolder),
);
vi.mock("../../process/modules", async () => (await import("src/ts/tests/moduleParserMocks")).createModulesMock());
vi.mock("../../parser/parser.svelte", async () => (await import("src/ts/tests/moduleParserMocks")).createParserMock());
vi.mock("../../globalApi.svelte", async () => (await import("../../tests/globalApiMock")).createGlobalApiMock());
vi.mock("../../alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());

setupChatStoreTests(serverHolder);

/** Exercise legacy rename receipts by sending an invalid final id only on the detached wire copy. */
function applyWithRename(chat: ChatModule, server: StoreBackedServer, work: Parameters<ChatModule["chatWorkBody"]>[0]) {
    const group = JSON.parse(chat.chatWorkBody(work).chats[0]);
    group.ops[0].chat.message.at(-1).chatId = "bad\tid";
    return server.store.applyChanges({ chats: [group] });
}

it("skips unchanged message ids in create and replace receipts, including replays", async () => {
    const { chat, server } = await boot();
    const messages = [m("x", "X"), m("y", "Y")];
    chat.createChat("c", { id: "j", name: "J", message: messages } as never);
    const created = JSON.parse(chat.chatWorkBody(chat.takeChatWork(new Set())).chats[0]);
    const first = server.store.applyChanges({ chats: [created] }).chats[0];
    const replay = server.store.applyChanges({ chats: [{ ...created, retry: true }] }).chats[0];
    expect(replay).toEqual(first);
    const replace = {
        ...created,
        groupId: "replace",
        baseRevision: first.revision,
        ops: [{ op: "replace", chat: created.ops[0].chat }],
    };
    const second = server.store.applyChanges({ chats: [replace] }).chats[0];
    expect([first, second].map((result) => result.messageIds?.length ?? 0)).toEqual([0, 0]);
    expect(server.chat("c", "j")?.data.message.map((message) => message.chatId)).toEqual(["x", "y"]);
});

describe("streaming message identity", () => {
    it("locks the generating message in its own chat only, not its copy in a branched chat that kept the message ids", async () => {
        const { chat, ref } = await boot();
        const source = chat.findChat(ref)!;
        const branch = chat.createChat("c", { ...clone(source), id: "branch", name: "Branch" } as any, { index: 0 });
        expect(ids(branch)).toEqual(ids(source));
        const refBranch = { chaId: "c", chatId: branch.id! };
        chat.applyServerGeneration(ref, { jobId: "J", messageId: "a", generationId: "g", text: "A", seq: 0 });
        expect(chat.isStreamingMessage(ref, "a")).toBe(true);
        expect(chat.isStreamingMessage(refBranch, "a")).toBe(false);
        expect(chat.isStreamingMessage({ chaId: "other", chatId: "k" }, "a")).toBe(false);
        expect(chat.isStreamingMessage(ref, "b")).toBe(false);
        expect(chat.isStreamingMessage(null, "a")).toBe(false);
        expect(chat.isStreamingMessage(ref, undefined)).toBe(false);
        // The copy's message is editable while the source's is locked.
        chat.setMessageText(refBranch, "a", "edited in the branch");
        expect(() => chat.setMessageText(ref, "a", "edited in the source")).toThrow(/being generated/);
        chat.endServerJob("J");
        expect(chat.isStreamingMessage(ref, "a")).toBe(false);
    });

    it("keeps one streaming entry per chat: a stream in another chat neither takes over nor clears this chat's entry", async () => {
        const { chat, ref } = await boot();
        chat.createChat("c", { id: "j", name: "J", message: [m("x", "X", "char")] } as any);
        const refJ = { chaId: "c", chatId: "j" };
        chat.applyServerGeneration(ref, { jobId: "A", messageId: "a", generationId: "gA", text: "A1", seq: 0 });
        expect(chat.streamingEntry(ref)).toEqual({ messageId: "a", mode: "off" });
        expect(chat.streamingEntry(refJ)).toBeNull();
        // B's first update sets its own chat's entry and leaves A's.
        chat.applyServerGeneration(refJ, { jobId: "B", messageId: "x", generationId: "gB", text: "X1", seq: 0 });
        expect(chat.streamingEntry(refJ)).toEqual({ messageId: "x", mode: "off" });
        expect(chat.streamingEntry(ref)).toEqual({ messageId: "a", mode: "off" });
        expect(chat.isStreamingMessage(ref, "a")).toBe(true);
        expect(chat.isStreamingMessage(refJ, "x")).toBe(true);
        expect(chat.isStreamingMessage(refJ, "a")).toBe(false);
        // A's later chunk keeps both.
        chat.applyServerGeneration(ref, { jobId: "A", messageId: "a", generationId: "gA", text: "A2", seq: 1 });
        expect(chat.isStreamingMessage(ref, "a")).toBe(true);
        expect(chat.isStreamingMessage(refJ, "x")).toBe(true);
        // B's release clears only B's entry.
        chat.endServerJob("B");
        expect(chat.streamingEntry(refJ)).toBeNull();
        expect(chat.isStreamingMessage(ref, "a")).toBe(true);
        expect(chat.streamingEntry(ref)).toEqual({ messageId: "a", mode: "off" });
        chat.endServerJob("A");
        expect(chat.streamingEntry(ref)).toBeNull();

        // The other order: the earlier stream ends first and the later one stays.
        chat.applyServerGeneration(ref, { jobId: "C", messageId: "c", generationId: "gC", text: "C1", seq: 0 });
        chat.applyServerGeneration(refJ, { jobId: "D", messageId: "x", generationId: "gD", text: "X2", seq: 0 });
        chat.endServerJob("C");
        expect(chat.streamingEntry(ref)).toBeNull();
        expect(chat.isStreamingMessage(refJ, "x")).toBe(true);
    });

    it("renames the streaming message when the server renames it in a whole-chat write of its chat, and leaves another character's chat with the same ids alone", async () => {
        const { chat, ref, take, apply, ack } = await boot();
        const { settings } = await import("../settingsViews.svelte");
        const other = { chaId: "other", chatId: "k" };
        chat.installCharacterChats(other.chaId, [chat.captureChatBaseline(ref).chat], {});
        // A replacement can be sent before a stream starts and acknowledged during it.
        const replaceRenaming = (renamed: string[], target: typeof ref, messageId: string) => {
            chat.replaceChat(ref, chat.findChat(ref)!);
            const work = take();
            const result = apply(work);
            result.chats[0] = { ...result.chats[0], messageIds: renamed };
            chat.applyServerGeneration(target, {
                jobId: target.chaId,
                messageId,
                generationId: target.chaId,
                text: "B",
                seq: 1,
            });
            ack(work, result);
        };
        settings.ui.streamingDisplayOptimizationMode = "balanced";
        replaceRenaming(["a", "b2", "c"], other, "b");
        expect(ids(chat.findChat(ref))).toEqual(["a", "b2", "c"]);
        expect(chat.streamingEntry(other)).toEqual({ messageId: "b", mode: "balanced" });

        settings.ui.streamingDisplayOptimizationMode = "strong";
        replaceRenaming(["a", "b3", "c"], ref, "b2");
        expect(ids(chat.findChat(ref))).toEqual(["a", "b3", "c"]);
        expect(chat.streamingEntry(ref)).toEqual({ messageId: "b3", mode: "strong" });
        expect(chat.streamingEntry(other)).toEqual({ messageId: "b", mode: "balanced" });
        expect(chat.isStreamingMessage(ref, "b3")).toBe(true);
    });
});

describe("map merges", () => {
    const record = (id: string) => ({ call: { id, name: "tool", arg: {} }, response: [{ type: "text", text: id }] });
    const stored = (server: Awaited<ReturnType<typeof boot>>["server"]) =>
        (server.chat("c", "k")!.data as { toolCalls?: Record<string, unknown> }).toolCalls;

    it("mergeChatMeta adds entries to the mirror and sends a `merge` the server applies onto the stored map, so another writer's entries are kept", async () => {
        const { server, chat, ref, commit } = await boot();
        // Nothing to merge: no work; a field that is not a map is refused.
        chat.mergeChatMeta(ref, "toolCalls", {});
        expectNoChatWork(chat);
        expect(() => chat.mergeChatMeta(ref, "note", { x: 1 })).toThrow(/cannot merge note/);
        chat.mergeChatMeta(ref, "toolCalls", { a: record("a") });
        chat.mergeChatMeta(ref, "toolCalls", { b: record("b") });
        chat.setChatMeta(ref, { note: "n" });
        expect(chat.findChat(ref)!.toolCalls).toEqual({ a: record("a"), b: record("b") });
        const { work } = commit();
        expect(work.groups[0].ops).toEqual([
            {
                ...expectedMetaEdit({ note: "n" }, { note: "" }),
                merge: { toolCalls: { a: record("a"), b: record("b") } },
            },
        ]);
        expect(stored(server)).toEqual({ a: record("a"), b: record("b") });
        // Another device adds `x` meanwhile; this tab's base is older: the merge keeps `x`.
        server.chatBatch([
            {
                characterId: "c",
                chatId: "k",
                baseRevision: server.chat("c", "k")!.revision,
                ops: [{ op: "meta", merge: { toolCalls: { x: record("x") } } }],
            },
        ]);
        chat.mergeChatMeta(ref, "toolCalls", { c: record("c") });
        commit();
        expect(stored(server)).toEqual({ a: record("a"), b: record("b"), x: record("x"), c: record("c") });
        // The entries are detached copies of the input.
        const input = { d: record("d") };
        chat.mergeChatMeta(ref, "toolCalls", input);
        input.d.response[0].text = "mutated after the call";
        // A lone merge op carries only its entries (set and unset appear once it coalesces).
        expect(commit().work.groups[0].ops).toEqual([{ op: "meta", merge: { toolCalls: { d: record("d") } } }]);
        expect(chat.findChat(ref)!.toolCalls!.d).toEqual(record("d"));
    });

    it("coalesces a merge with the meta ops around it: a later set or unset of the field replaces the entries, a merge after a set or unset goes into the set value", async () => {
        const { server, chat, ref, commit } = await boot();
        chat.mergeChatMeta(ref, "toolCalls", { d: record("d") });
        chat.setChatMeta(ref, { toolCalls: { e: record("e") } });
        chat.mergeChatMeta(ref, "toolCalls", { f: record("f") });
        expect(commit().work.groups[0].ops).toEqual([
            { op: "meta", set: { toolCalls: { e: record("e"), f: record("f") } }, unset: [] },
        ]);
        expect(stored(server)).toEqual({ e: record("e"), f: record("f") });
        chat.setChatMeta(ref, {}, ["toolCalls"]);
        chat.mergeChatMeta(ref, "toolCalls", { g: record("g") });
        expect(commit().work.groups[0].ops).toEqual([
            { op: "meta", set: { toolCalls: { g: record("g") } }, unset: [] },
        ]);
        expect(stored(server)).toEqual({ g: record("g") });
        chat.mergeChatMeta(ref, "toolCalls", { h: record("h") });
        chat.setChatMeta(ref, {}, ["toolCalls"]);
        expect(commit().work.groups[0].ops).toEqual([{ op: "meta", set: {}, unset: ["toolCalls"] }]);
        expect(stored(server)).toBeUndefined();
        expect(chat.findChat(ref)!.toolCalls).toBeUndefined();
        // Two merges of the same id: the later entry wins, as on the server.
        chat.mergeChatMeta(ref, "toolCalls", { i: record("i") });
        chat.mergeChatMeta(ref, "toolCalls", { i: { ...record("i"), response: [{ type: "text", text: "newer" }] } });
        expect(commit().work.groups[0].ops).toEqual([
            {
                op: "meta",
                set: {},
                unset: [],
                merge: { toolCalls: { i: { ...record("i"), response: [{ type: "text", text: "newer" }] } } },
            },
        ]);
        expect(stored(server)).toEqual({ i: { ...record("i"), response: [{ type: "text", text: "newer" }] } });
    });
});

describe("field patches and entry removals", () => {
    const LIMIT = 60 * 1024;
    const stored = (server: Awaited<ReturnType<typeof boot>>["server"], chatId: string, id: string) =>
        server.chat("c", chatId)!.data.message.find((message) => message.chatId === id) as unknown as Record<
            string,
            unknown
        >;
    const message = (chat: ChatModule, ref: { chaId: string; chatId: string }, id: string) =>
        chat.findChat(ref)!.message.find((message) => message.chatId === id) as unknown as Record<string, unknown>;
    const scriptstate = (server: Awaited<ReturnType<typeof boot>>["server"]) =>
        (server.chat("c", "k")!.data as { scriptstate?: unknown }).scriptstate;

    it("patchMessage sends only the named fields, so a tab on an older base cannot revert another tab's text by toggling Disable; a field the mirror already holds and a removal it lacks still go", async () => {
        const { server, chat, ref, commit } = await boot();
        server.chatBatch([
            {
                characterId: "c",
                chatId: "k",
                baseRevision: server.chat("c", "k")!.revision,
                ops: [{ op: "setText", id: "a", text: "A by the other tab" }],
            },
        ]);
        const input = { disabled: true };
        chat.patchMessage(ref, "a", input);
        (input as { disabled: unknown }).disabled = "mutated after the call";
        // The mirror changed in place (still its older text), the op carries the one field.
        expect(message(chat, ref, "a")).toEqual({ ...m("a", "A", "char"), disabled: true });
        const applied = commit();
        expect(applied.work.groups[0].ops).toEqual([{ op: "patchMessage", id: "a", set: { disabled: true } }]);
        expect(applied.result.chats[0].stale).toBe(true);
        expect(stored(server, "k", "a")).toEqual({ ...m("a", "A by the other tab", "char"), disabled: true });

        // A value the mirror already holds is sent (the server's copy may differ, and the write closes
        // the message's generation fence), without a mirror change; so is a removal of a field the
        // mirror lacks. Nothing is queued when no field is left.
        const version = chat.captureChatBaseline(ref).version;
        chat.patchMessage(ref, "b", { data: "B" });
        expect(chat.captureChatBaseline(ref).version).toBe(version);
        chat.patchMessage(ref, "c", {}, ["disabled"]);
        expect(chat.captureChatBaseline(ref).version).toBe(version);
        chat.patchMessage(ref, "c", {});
        chat.patchMessage(ref, "c", { translation: null }, ["translation"]);
        const { work } = commit();
        expect(work.groups[0].ops).toEqual([
            expectedTextPatch("b", "B", { data: "B" }),
            { op: "patchMessage", id: "c", unset: ["disabled"] },
        ]);
        expect(stored(server, "k", "b")).toEqual(m("b", "B"));
        expect(stored(server, "k", "c")).toEqual(m("c", "C", "char"));

        // The stored translation is the `setTranslation` op's: a patch naming it leaves it, and the
        // message's other fields are kept as stored.
        const T = {
            text: "ㄷ",
            sourceHash: translationSourceHash("C"),
            targetLanguage: "ko",
            translatedAt: 1,
        } as MessageTranslation;
        expect(chat.setMessageTranslation(ref, "c", T)).toBe(true);
        commit();
        chat.patchMessage(ref, "c", { translation: { ...T, text: "older" }, name: "n" }, ["translation"]);
        expect(message(chat, ref, "c")).toEqual({ ...m("c", "C", "char"), name: "n", translation: T });
        expect(commit().work.groups[0].ops).toEqual([{ op: "patchMessage", id: "c", set: { name: "n" } }]);
        expect(stored(server, "k", "c")).toEqual({ ...m("c", "C", "char"), name: "n", translation: T });
    });

    it("patchMessage refuses a malformed patch, a missing message, and a locked message before anything changes", async () => {
        const { chat, ref, take } = await boot();
        const before = clone(chat.findChat(ref)!.message);
        const shape = /patchMessage needs/;
        expect(() => chat.patchMessage(ref, "zz", { disabled: true })).toThrow(/No message zz/);
        expect(() => chat.patchMessage(ref, "a", [] as any)).toThrow(shape);
        expect(() => chat.patchMessage(ref, "a", "disabled" as any)).toThrow(shape);
        expect(() => chat.patchMessage(ref, "a", {}, [1] as any)).toThrow(shape);
        expect(() => chat.patchMessage(ref, "a", {}, new Array<string>(1))).toThrow(shape);
        expect(() => chat.patchMessage(ref, "a", { chatId: "other" })).toThrow(/cannot change chatId/);
        expect(() => chat.patchMessage(ref, "a", {}, ["chatId"])).toThrow(/cannot change chatId/);
        expect(() => chat.patchMessage(ref, "a", JSON.parse('{"__proto__": {"x": 1}}'))).toThrow(
            /cannot change __proto__/,
        );
        expect(() => chat.patchMessage(ref, "a", {}, ["__proto__"])).toThrow(/cannot change __proto__/);
        expect(() => chat.patchMessage(ref, "a", {}, ["role"])).toThrow(/cannot unset role or data/);
        expect(() => chat.patchMessage(ref, "a", {}, ["data"])).toThrow(/cannot unset role or data/);
        expect(() => chat.patchMessage(ref, "a", { disabled: true }, ["disabled"])).toThrow(
            /sets and unsets the same field/,
        );
        expect(() => chat.patchMessage(ref, "a", { role: "system" } as any)).toThrow(/role must be user or char/);
        expect(() => chat.patchMessage(ref, "a", { data: 7 } as any)).toThrow(/data must be a string/);
        // A nested own `__proto__` is a legal value; only the field name is refused.
        chat.patchMessage(ref, "a", { custom: JSON.parse('{"__proto__": {"keep": true}, "x": 1}') });
        expect(Object.hasOwn(message(chat, ref, "a").custom as object, "__proto__")).toBe(true);
        chat.patchMessage(ref, "a", {}, ["custom"]);
        expect(chat.findChat(ref)!.message).toEqual(before);

        // The job's accepted snapshot holds the stored text so far: the message is locked.
        chat.applyServerGeneration(ref, { jobId: "J", messageId: "b", generationId: "g", text: "B", seq: 0 });
        expect(() => chat.patchMessage(ref, "b", { disabled: true })).toThrow(/being generated/);
        expect(chat.findChat(ref)!.message).toEqual(before);
        // Two patches of `a` that undo each other: an op the server applies as a no-op, nothing else.
        expect(take().groups[0].ops).toEqual([{ op: "patchMessage", id: "a", set: {}, unset: ["custom"] }]);
    });

    it("coalesces a patch with the unsent writes of its message as the server would apply them in order, never across messages", async () => {
        const { server, chat, ref, commit } = await boot();
        // patch + patch: a later unset drops the earlier set, a later set drops the earlier unset.
        chat.patchMessage(ref, "a", { disabled: true, name: "n1" });
        chat.patchMessage(ref, "a", {}, ["disabled"]);
        chat.patchMessage(ref, "a", { disabled: "allBefore" });
        // The manual text expectation stays attached to its own operation.
        chat.setMessageText(ref, "a", "A2");
        // text + patch stays two ops (a text write may carry a generation).
        chat.setMessageText(ref, "b", "B2");
        chat.patchMessage(ref, "b", { disabled: true });
        // patch + a whole row stays two ops; the row replaces the patched fields.
        chat.replaceMessage(ref, m("b", "B3"));
        // a whole row + patch: the patch goes into the row.
        chat.replaceMessage(ref, { ...m("c", "C2", "char"), name: "old" });
        chat.patchMessage(ref, "c", { disabled: true }, ["name"]);
        const { work } = commit();
        expect(work.groups[0].ops).toEqual([
            { op: "patchMessage", id: "a", set: { name: "n1", disabled: "allBefore" }, unset: [] },
            {
                op: "setText",
                id: "a",
                text: "A2",
                expectBaseLength: 1,
                expectBaseHash: textHash("A"),
                expectCandidateId: null,
            },
            {
                op: "setText",
                id: "b",
                text: "B2",
                expectBaseLength: 1,
                expectBaseHash: textHash("B"),
                expectCandidateId: null,
            },
            { op: "patchMessage", id: "b", set: { disabled: true } },
            { op: "setMessage", message: m("b", "B3") },
            { op: "setMessage", message: { ...m("c", "C2", "char"), disabled: true } },
        ]);
        // The server holds what the mirror holds.
        expect(server.chat("c", "k")!.data.message).toEqual(clone(chat.findChat(ref)!.message));
        expect(server.chat("c", "k")!.data.message).toEqual([
            { ...m("a", "A2", "char"), name: "n1", disabled: "allBefore" },
            m("b", "B3"),
            { ...m("c", "C2", "char"), disabled: true },
        ]);
    });

    it("goes out in the unload request, and a patch queued behind a create follows the server's rename of its message id", async () => {
        const { server, chat, ref, take, ack, commit } = await boot();
        chat.patchMessage(ref, "a", { disabled: true });
        const [request] = chat.unloadPendingChatWork(LIMIT);
        expect(request.work.groups[0].ops).toEqual([{ op: "patchMessage", id: "a", set: { disabled: true } }]);
        chat.trackUnloadWork(request.work);
        chat.settleUnloadWork(request.work, server.store.applyChanges(JSON.parse(request.body)).chats);
        expect(stored(server, "k", "a")).toEqual({ ...m("a", "A", "char"), disabled: true });
        expectNoChatWork(chat);

        // The create is in flight when the patch is queued; the server renames the message.
        const refN = { chaId: "c", chatId: "n" };
        chat.createChat("c", { id: "n", name: "N", note: "", localLore: [], message: [m("optimistic", "old")] } as any);
        const create = take();
        chat.patchMessage(refN, "optimistic", { disabled: true });
        ack(create, applyWithRename(chat, server, create));
        const serverId = server.chat("c", "n")!.data.message[0].chatId as string;
        expect(serverId).not.toBe("optimistic");
        expect(chat.findChat(refN)!.message[0]).toEqual({ ...m(serverId, "old"), disabled: true });
        const { work } = commit();
        expect(work.groups[0].ops).toEqual([{ op: "patchMessage", id: serverId, set: { disabled: true } }]);
        expect(stored(server, "n", serverId)).toEqual({ ...m(serverId, "old"), disabled: true });
    });

    it("mergeChatMeta removes entries (`mergeUnset`) and keeps what another writer added on an older base; a removal is sent also for an entry the mirror lacks, and is never folded", async () => {
        const { server, chat, ref, take, commit } = await boot();
        chat.setChatMeta(ref, { scriptstate: { $a: "1", $c: "3" } });
        commit();
        // Another tab adds `$x` meanwhile; this tab (older base) changes `$b` and removes `$c`.
        server.chatBatch([
            {
                characterId: "c",
                chatId: "k",
                baseRevision: server.chat("c", "k")!.revision,
                ops: [{ op: "meta", merge: { scriptstate: { $x: "x" } } }],
            },
        ]);
        const removals = ["$c"];
        chat.mergeChatMeta(ref, "scriptstate", { $b: "2" }, removals);
        removals.push("$a");
        expect((chat.findChat(ref) as any).scriptstate).toEqual({ $a: "1", $b: "2" });
        const applied = commit();
        expect(applied.work.groups[0].ops).toEqual([
            { op: "meta", merge: { scriptstate: { $b: "2" } }, mergeUnset: { scriptstate: ["$c"] } },
        ]);
        expect(applied.result.chats[0].stale).toBe(true);
        expect(scriptstate(server)).toEqual({ $a: "1", $x: "x", $b: "2" });

        // Removals alone (also of an entry the mirror lacks: the server's copy may hold it), an id
        // both added and removed (added), an entry normalized away before the overlap check (its
        // removal stays), and a set after them: none of these fold.
        chat.mergeChatMeta(ref, "scriptstate", {}, ["$nothere", "$nothere"]);
        chat.mergeChatMeta(ref, "scriptstate", { $d: "4" }, ["$d"]);
        chat.mergeChatMeta(ref, "scriptstate", { $a: undefined }, ["$a"]);
        chat.setChatMeta(ref, { note: "after" });
        expect((chat.findChat(ref) as any).scriptstate).toEqual({ $b: "2", $d: "4" });
        const { work } = commit();
        expect(work.groups[0].ops).toEqual([
            { op: "meta", mergeUnset: { scriptstate: ["$nothere"] } },
            { op: "meta", merge: { scriptstate: { $d: "4" } } },
            { op: "meta", mergeUnset: { scriptstate: ["$a"] } },
            expectedMetaEdit({ note: "after" }, { note: "" }),
        ]);
        expect(scriptstate(server)).toEqual({ $x: "x", $b: "2", $d: "4" });

        // Nothing to do, and malformed arguments, change nothing.
        chat.mergeChatMeta(ref, "scriptstate", {}, []);
        expect(() => chat.mergeChatMeta(ref, "scriptstate", [] as any)).toThrow(/needs entries and entry ids/);
        expect(() => chat.mergeChatMeta(ref, "scriptstate", {}, [1] as any)).toThrow(/needs entries and entry ids/);
        expect(() => chat.mergeChatMeta(ref, "scriptstate", {}, new Array<string>(1))).toThrow(
            /needs entries and entry ids/,
        );
        expect((chat.findChat(ref) as any).scriptstate).toEqual({ $b: "2", $d: "4" });
        // Nothing queued (the chat is marked for an idle refresh since its stale acknowledgement).
        expect(take().groups).toEqual([]);
    });

    it("mergeChatMeta onto a field that is not a map: removals leave it, entries replace it, and a merge after a set of such a value is not folded into it", async () => {
        const { server, chat, ref, commit } = await boot();
        chat.setChatMeta(ref, { scriptstate: "ab" });
        chat.mergeChatMeta(ref, "scriptstate", {}, ["$z"]);
        expect((chat.findChat(ref) as any).scriptstate).toBe("ab");
        expect(commit().work.groups[0].ops).toEqual([
            { op: "meta", set: { scriptstate: "ab" }, unset: [] },
            { op: "meta", mergeUnset: { scriptstate: ["$z"] } },
        ]);
        expect(scriptstate(server)).toBe("ab");
        chat.mergeChatMeta(ref, "scriptstate", { $x: "1" });
        expect((chat.findChat(ref) as any).scriptstate).toEqual({ $x: "1" });
        commit();
        expect(scriptstate(server)).toEqual({ $x: "1" });
        // Set to a non-map, then entries: two ops (a fold would spread "cd" into the entries).
        chat.setChatMeta(ref, { scriptstate: "cd" });
        chat.mergeChatMeta(ref, "scriptstate", { $y: "2" });
        expect((chat.findChat(ref) as any).scriptstate).toEqual({ $y: "2" });
        expect(commit().work.groups[0].ops).toEqual([
            { op: "meta", set: { scriptstate: "cd" }, unset: [] },
            { op: "meta", merge: { scriptstate: { $y: "2" } } },
        ]);
        expect(scriptstate(server)).toEqual({ $y: "2" });
        // Set to a map, then entries: one op, the entries in the set value.
        chat.setChatMeta(ref, { scriptstate: { $e: "5" } });
        chat.mergeChatMeta(ref, "scriptstate", { $f: "6" });
        expect(commit().work.groups[0].ops).toEqual([
            { op: "meta", set: { scriptstate: { $e: "5", $f: "6" } }, unset: [] },
        ]);
        expect(scriptstate(server)).toEqual({ $e: "5", $f: "6" });
    });

    it("mergeChatMeta keeps an entry named __proto__ as an own entry of the mirror, as the server stores it", async () => {
        const { server, chat, ref, commit } = await boot();
        chat.mergeChatMeta(ref, "scriptstate", JSON.parse('{"__proto__": "p", "$old": "old"}'));
        commit();
        expect(Object.hasOwn(scriptstate(server) as object, "__proto__")).toBe(true);
        chat.mergeChatMeta(ref, "scriptstate", { $new: "new" }, ["$old"]);
        const held = (chat.findChat(ref) as any).scriptstate as Record<string, unknown>;
        expect(Object.hasOwn(held, "__proto__")).toBe(true);
        expect(JSON.stringify(held)).toBe(JSON.stringify(JSON.parse('{"__proto__": "p", "$new": "new"}')));
        commit();
        expect(JSON.stringify(scriptstate(server))).toBe(JSON.stringify(held));
    });

    it("patchChatList sends the ids it adds and removes, and never folds them into another change of the list", async () => {
        const { server, chat, ref, take, commit } = await boot();
        const held = () => chat.findChat(ref)!.bookmarks;
        const stored = () => server.chat("c", "k")!.data.bookmarks;
        chat.patchChatList(ref, "bookmarks", [], ["none"]);
        expect(chat.findChat(ref)).not.toHaveProperty("bookmarks");
        chat.patchChatList(ref, "bookmarks", ["a"]);
        chat.patchChatList(ref, "bookmarks", ["b"], ["a"]);
        expect(held()).toEqual(["b"]);
        chat.setChatMeta(ref, { bookmarks: ["b", "c"] });
        chat.patchChatList(ref, "bookmarks", ["d", "b"]);
        expect(held()).toEqual(["b", "c", "d"]);
        expect(commit().work.groups[0].ops).toEqual([
            { op: "meta", listRemove: { bookmarks: ["none"] } },
            { op: "meta", listAdd: { bookmarks: ["a"] } },
            { op: "meta", listAdd: { bookmarks: ["b"] }, listRemove: { bookmarks: ["a"] } },
            { op: "meta", set: { bookmarks: ["b", "c"] }, unset: [] },
            { op: "meta", listAdd: { bookmarks: ["d", "b"] } },
        ]);
        expect(stored()).toEqual(held());
        chat.patchChatList(ref, "bookmarks", []);
        expect(() => chat.patchChatList(ref, "suggestMessages", ["a"])).toThrow(/cannot change suggestMessages/);
        expect(take().groups).toEqual([]);
    });
});

describe("message translations", () => {
    const tr = (text: string, source: string, extra: Partial<MessageTranslation> = {}): MessageTranslation => ({
        text,
        sourceHash: translationSourceHash(source),
        targetLanguage: "ko",
        translatedAt: 1,
        ...extra,
    });
    const stored = (server: Awaited<ReturnType<typeof boot>>["server"], chatId: string, id: string) =>
        server.chat("c", chatId)!.data.message.find((message) => message.chatId === id) as unknown as Record<
            string,
            unknown
        >;
    const message = (chat: ChatModule, ref: { chaId: string; chatId: string }, id: string) =>
        chat.findChat(ref)!.message.find((message) => message.chatId === id) as unknown as Record<string, unknown>;

    it("setMessageTranslation takes a translation of the current text from a detached copy, refuses a stale, malformed, or locked one without changing anything, never coalesces, and the op lands through the batch and the unload request", async () => {
        const { server, chat, ref, take, commit } = await boot();
        const T = tr("ㄱ", "A");
        // Refused: a translation of another text (false, nothing queued), a malformed one, a missing
        // message, and a message a server job generates.
        expect(chat.setMessageTranslation(ref, "a", tr("x", "not A"))).toBe(false);
        expect(() => chat.setMessageTranslation(ref, "a", { text: "x" } as never)).toThrow(/Not a message translation/);
        expect(() => chat.setMessageTranslation(ref, "zz", T)).toThrow(/No message zz/);
        chat.applyServerGeneration(ref, { jobId: "J", messageId: "b", generationId: "g", text: "partial", seq: 0 });
        expect(() => chat.setMessageTranslation(ref, "b", tr("x", "partial"))).toThrow(/being generated/);
        // Nothing was queued; the job's end only asks for the usual idle re-read of its chat.
        expect(take().groups).toEqual([]);
        chat.endServerJob("J");
        expect(chat.idleChatRefreshes()).toEqual([ref]);
        const afterJob = server.store.readRefs([], { chats: [{ characterId: "c", id: "k" }] }).chats[0];
        expect(chat.finishIdleChatRefresh(afterJob as any)).toBe(true);
        expectNoChatWork(chat);
        expect(message(chat, ref, "a")).not.toHaveProperty("translation");
        expect(message(chat, ref, "b")).not.toHaveProperty("translation");

        // Taken: from a detached copy; a clear and a set behind it stay separate ops.
        const input = clone(T);
        expect(chat.setMessageTranslation(ref, "a", input)).toBe(true);
        input.text = "mutated after the call";
        expect(message(chat, ref, "a")).toEqual({ ...m("a", "A", "char"), translation: T });
        expect(storedTranslation(message(chat, ref, "a") as never)).toBe("ㄱ");
        expect(chat.setMessageTranslation(ref, "a", null)).toBe(true);
        expect(message(chat, ref, "a")).not.toHaveProperty("translation");
        expect(chat.setMessageTranslation(ref, "a", T)).toBe(true);
        const first = commit();
        expect(first.work.groups[0].ops).toEqual([
            { op: "setTranslation", id: "a", translation: T },
            { op: "setTranslation", id: "a", translation: null },
            { op: "setTranslation", id: "a", translation: T },
        ]);
        expect(first.result.chats[0].translations).toEqual(["applied", "applied", "applied"]);
        expect(first.result.chats[0].stale).toBeUndefined();
        expect(stored(server, "k", "a")).toEqual({ ...m("a", "A", "char"), translation: T });

        // A text edit after it leaves the field on both sides, stale by hash.
        chat.setMessageText(ref, "a", "A2");
        commit();
        expect(stored(server, "k", "a")).toEqual({ ...m("a", "A2", "char"), translation: T });
        expect(storedTranslation(stored(server, "k", "a") as never)).toBeNull();
        expect(storedTranslation(message(chat, ref, "a") as never)).toBeNull();

        // A pending setTranslation is by-id work: it goes out with the page.
        const T2 = tr("ㄱ2", "A2");
        expect(chat.setMessageTranslation(ref, "a", T2)).toBe(true);
        const [request] = chat.unloadPendingChatWork(60 * 1024);
        chat.trackUnloadWork(request.work);
        expect(JSON.parse(request.body).chats[0].ops).toEqual([{ op: "setTranslation", id: "a", translation: T2 }]);
        const answer = server.store.applyChanges(JSON.parse(request.body));
        expect(answer.chats[0].translations).toEqual(["applied"]);
        chat.settleUnloadWork(request.work, answer.chats);
        expect(stored(server, "k", "a")).toEqual({ ...m("a", "A2", "char"), translation: T2 });
        expectNoChatWork(chat);
    });

    it("replaceMessage keeps the held translation as the server keeps its stored one, and a translation the server ignores leaves the result stale so the idle refresh converges the mirror", async () => {
        const { server, chat, ref, commit } = await boot();
        const T = tr("ㄱ", "A");
        expect(chat.setMessageTranslation(ref, "a", T)).toBe(true);
        commit();

        // A whole-message write from a copy without the key, then from one with an older translation.
        chat.replaceMessage(ref, { ...m("a", "A", "char"), name: "n" });
        expect(message(chat, ref, "a")).toEqual({ ...m("a", "A", "char"), name: "n", translation: T });
        const replaced = commit();
        expect(replaced.work.groups[0].ops).toEqual([
            { op: "setMessage", message: { ...m("a", "A", "char"), name: "n", translation: T } },
        ]);
        expect(stored(server, "k", "a")).toEqual({ ...m("a", "A", "char"), name: "n", translation: T });
        chat.replaceMessage(ref, { ...m("a", "A", "char"), translation: tr("old", "A", { translatedAt: 0 }) });
        expect(message(chat, ref, "a")).toEqual({ ...m("a", "A", "char"), translation: T });
        commit();
        expect(stored(server, "k", "a")).toEqual({ ...m("a", "A", "char"), translation: T });

        // Another tab edits the text; this tab, still showing "A", translates it: taken locally (the
        // hash matches its copy), ignored by the server, which also says the base is older.
        server.chatBatch([
            {
                characterId: "c",
                chatId: "k",
                baseRevision: server.chat("c", "k")!.revision,
                ops: [{ op: "setText", id: "a", text: "remote" }],
            },
        ]);
        const T2 = tr("ㄱ2", "A", { translatedAt: 2 });
        expect(chat.setMessageTranslation(ref, "a", T2)).toBe(true);
        expect(message(chat, ref, "a")).toEqual({ ...m("a", "A", "char"), translation: T2 });
        const ignored = commit();
        expect(ignored.result.chats[0]).toMatchObject({ translations: ["ignored"], stale: true });
        expect(stored(server, "k", "a")).toEqual({ ...m("a", "remote", "char"), translation: T });

        // The idle re-read replaces the optimistic copy with the server's: the older translation,
        // stale by hash.
        expect(chat.idleChatRefreshes()).toEqual([ref]);
        const refreshed = server.store.readRefs([], { chats: [{ characterId: "c", id: "k" }] }).chats[0];
        expect(chat.finishIdleChatRefresh(refreshed as any)).toBe(true);
        expect(message(chat, ref, "a")).toEqual({ ...m("a", "remote", "char"), translation: T });
        expect(storedTranslation(message(chat, ref, "a") as never)).toBeNull();
        expectNoChatWork(chat);
        expect(chat.chatDiscardsSince(0)).toEqual([]);
    });

    it("drops a translation that is not a MessageTranslation wherever messages come in, so the mirror holds the server's copy and a create whose acknowledgement was lost is recognized with the edit made meanwhile kept", async () => {
        const { server, chat, take, applyForgotten, recover, commit } = await boot();
        const ref = { chaId: "c", chatId: "n" };
        const T = tr("ㄷ", "C");
        const stale = tr("ㅅ", "before the edit");
        chat.createChat("c", {
            id: "n",
            name: "N",
            message: [
                { ...m("x", "old"), translation: "legacy string" },
                { ...m("y", "Y"), translation: null },
                { ...m("z", "C"), translation: T },
                { ...m("w", "W"), translation: stale },
            ],
        } as any);
        const translations = (messages: readonly unknown[]) =>
            messages.map((entry) => (entry as Record<string, unknown>).translation);
        expect(translations(chat.findChat(ref)!.message)).toEqual([undefined, undefined, T, stale]);
        expect(message(chat, ref, "x")).not.toHaveProperty("translation");
        expect(message(chat, ref, "y")).not.toHaveProperty("translation");
        const sent = take();
        // Landed, but not remembered by its id: the retry below meets the ordinary checks.
        applyForgotten(sent);
        expect(translations(server.chat("c", "n")!.data.message)).toEqual([undefined, undefined, T, stale]);
        expect(stored(server, "n", "x")).toEqual(m("x", "old"));

        // The answer was lost; the retry of the create is recognized as landed (the mirror's copy
        // matches the server's, translations included) and the newer edit goes out after it.
        chat.setMessageText(ref, "x", "newer edit");
        chat.requeueChatWork(sent);
        const { conflicts, reloaded } = recover(take());
        expect(conflicts).toHaveLength(1);
        expect(reloaded).toBe(false);
        const { work } = commit();
        expect(work.groups[0].ops.map((op) => op.op)).toEqual(["setText"]);
        expect(server.texts("c", "n")).toEqual(["newer edit", "Y", "C", "W"]);
        expect(chat.chatDiscardsSince(0)).toEqual([]);
        expectNoChatWork(chat);

        // An appended message is taken in the same way.
        chat.appendMessage(ref, { ...m("v", "V"), translation: { text: "no hash" } } as any);
        expect(message(chat, ref, "v")).toEqual(m("v", "V"));
        commit();
        expect(stored(server, "n", "v")).toEqual(m("v", "V"));
    });
});

describe("message positions", () => {
    let frames: FrameRequestCallback[];

    beforeEach(() => {
        frames = [];
        vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
    });

    afterEach(() => vi.unstubAllGlobals());

    it("appends a hook's fresh tail messages with one position build and ordered anchors", async () => {
        const { chat, ref, take } = await boot();
        const measurePositions = await observeMessagePositions();
        const baseline = chat.captureChatBaseline(ref);
        const added = Array.from({ length: 8 }, (_, index) => m(`new-${index}`, `New ${index}`));
        const result = clone(baseline.chat);
        result.message.push(...added);
        const before = measurePositions();

        chat.applyChatResult(baseline, result);

        expect(measurePositions(before).builds).toBeLessThanOrEqual(1);
        expect(chat.findChat(ref)!.message).toEqual([...baseline.chat.message, ...added]);
        expect(take().groups.map((group) => group.ops)).toEqual([
            added.map((message, index) => ({
                op: "append",
                messages: [message],
                anchor: { after: index === 0 ? "c" : `new-${index - 1}` },
            })),
        ]);
    });

    it("caches repeated misses and finds ids after append, insertion and rename", async () => {
        const { chat, ref } = await boot();
        const measurePositions = await observeMessagePositions();
        const before = measurePositions();
        for (let repeat = 0; repeat < 4; repeat++) {
            expect(chat.messagePositionOf(ref, "new-tail")).toBe(-1);
            expect(chat.heldMessageById(ref, "new-tail")).toBeUndefined();
        }
        expect(measurePositions(before).builds).toBeLessThanOrEqual(1);

        chat.appendMessage(ref, m("new-tail", "Tail"));
        expect(chat.messagePositionOf(ref, "new-tail")).toBe(3);
        expect(chat.heldMessageById(ref, "new-tail")).toEqual(m("new-tail", "Tail"));

        const cached = measurePositions();
        for (const id of ["inserted", "renamed"]) {
            for (let repeat = 0; repeat < 4; repeat++) {
                expect(chat.messagePositionOf(ref, id)).toBe(-1);
                expect(chat.heldMessageById(ref, id)).toBeUndefined();
            }
        }
        expect(measurePositions(cached).builds).toBe(0);
        chat.appendMessage(ref, m("inserted", "Between A and B"), { anchor: { after: "a" } });
        expect(chat.messagePositionOf(ref, "inserted")).toBe(1);
        expect(chat.heldMessageById(ref, "inserted")).toEqual(m("inserted", "Between A and B"));
        expect(chat.messagePositionOf(ref, "b")).toBe(2);
        expect(chat.messagePositionOf(ref, "renamed")).toBe(-1);

        const replacement = clone(chat.findChat(ref)!);
        chat.replaceChat(ref, {
            ...replacement,
            message: replacement.message.map((row, index) => (index === 2 ? { ...row, chatId: "renamed" } : row)),
        });
        expect(chat.messagePositionOf(ref, "renamed")).toBe(2);
        expect(chat.heldMessageById(ref, "renamed")).toEqual(m("renamed", "B"));
        expect(chat.messagePositionOf(ref, "b")).toBe(-1);
        expect(ids(chat.findChat(ref))).toEqual(["a", "inserted", "renamed", "c", "new-tail"]);
    });

    it.each([
        { placement: "at the tail", anchor: undefined, expectedPosition: 3 },
        { placement: "between a and b", anchor: { after: "a" }, expectedPosition: 1 },
    ])("updates reactive reads when a missing id is inserted $placement", async ({ anchor, expectedPosition }) => {
        const { chat, ref } = await boot();
        const { createProbe } = await import("./reactiveProbe.svelte");
        const { flushSync } = await import("svelte");
        // Start with a cached index so the reads depend on the miss itself.
        expect(chat.messagePositionOf(ref, "a")).toBe(0);
        const position = createProbe(() => chat.messagePositionOf(ref, "later"));
        const derivedPosition = createProbe(position.derived);
        const row = createProbe(() => chat.heldMessageById(ref, "later"));
        try {
            expect(position.seen).toEqual([-1]);
            expect(derivedPosition.seen).toEqual([-1]);
            expect(position.derived()).toBe(-1);
            expect(row.seen).toEqual([undefined]);
            expect(row.derived()).toBeUndefined();

            chat.appendMessage(ref, m("later", "Now present"), { anchor });
            flushSync();

            expect(position.seen).toEqual([-1, expectedPosition]);
            expect(derivedPosition.seen).toEqual([-1, expectedPosition]);
            expect(position.derived()).toBe(expectedPosition);
            expect(row.seen).toEqual([undefined, m("later", "Now present")]);
            expect(row.derived()).toEqual(m("later", "Now present"));
        } finally {
            derivedPosition.dispose();
            position.dispose();
            row.dispose();
        }
    });

    it("removes the tail of a 200,000-row chat and queues its remove op", async () => {
        const { chat, ref, server, take } = await boot();
        const record = server.chat("c", "k")!;
        const count = 200_000;
        chat.acceptRemoteChat({
            ...record,
            data: {
                ...record.data,
                message: Array.from({ length: count }, (_, index) => m(`row-${index}`, "")),
            },
        });

        chat.removeMessagesUnasked(ref, [`row-${count - 1}`]);

        const survivors = chat.findChat(ref)!.message;
        expect(survivors).toHaveLength(count - 1);
        expect(survivors[0].chatId).toBe("row-0");
        expect(survivors.at(-1)!.chatId).toBe(`row-${count - 2}`);
        expect(take().groups.map((group) => group.ops)).toEqual([[expectedRemoval(`row-${count - 1}`, "")]]);
    });

    it("deletes a message right after this tab edited it, in the same save or behind it", async () => {
        for (const inFlight of [false, true]) {
            const { chat, ref, server, take, commit, apply, ack } = await boot();
            chat.setMessageText(ref, "c", "Edited here");
            const edit = inFlight ? take() : null;
            chat.setMessageText(ref, "c", "Edited again");
            chat.removeMessages(ref, ["c"]);
            if (edit) ack(edit, apply(edit));
            commit();
            expect(server.texts("c", "k")).toEqual(["A", "B"]);
            expectNoChatWork(chat);
        }
    });

    it("deletes a reply with rerolls after this tab wrote below it or put it back, for which the server counts a change of them", async () => {
        const candidates = ["C", "Second"].map((data, index) => ({
            id: `reroll-${index}`,
            data,
            scriptstateAfter: { $mood: data },
        }));
        for (const inFlight of [false, true]) {
            const { chat, ref, server, take, commit, apply, ack } = await boot();
            server.chatBatch([
                {
                    characterId: "c",
                    chatId: "k",
                    baseRevision: server.chat("c", "k")!.revision,
                    ops: [
                        { op: "begin", id: "c", generationId: "reply" },
                        {
                            op: "setMessage",
                            message: { ...m("c", "C", "char"), candidates, selected: 0 },
                            generation: { id: "reply", seq: 1, final: true },
                        },
                    ],
                },
            ]);
            chat.acceptRemoteChat(server.chat("c", "k")!);
            expect(chat.findChat(ref)!.message[2].candidates).toEqual(candidates);

            chat.appendMessage(ref, m("d", "Next"));
            chat.appendMessage(ref, { ...m("e", "C", "char"), candidates, selected: 0, candidatesRevision: 3 });
            const append = inFlight ? take() : null;
            chat.removeMessages(ref, ["c"]);
            chat.removeMessages(ref, ["e"]);
            if (append) ack(append, apply(append));
            commit();
            expect(server.texts("c", "k")).toEqual(["A", "B", "Next"]);
            expectNoChatWork(chat);
        }
    });

    /** Reply `c` of a server job that ended while this tab had unsent work: it shows the stream, the server another text. */
    async function endReply(withCopy: boolean) {
        const booted = await boot();
        const { chat, ref, server } = booted;
        const generation = { id: "reply", seq: 2, final: true };
        const streamed = { messageId: "c", generationId: generation.id, text: "Streamed", seq: 1 };
        chat.applyServerGeneration(ref, { jobId: "J", ...streamed });
        server.chatBatch([
            {
                characterId: "c",
                chatId: "k",
                baseRevision: server.chat("c", "k")!.revision,
                ops: [
                    { op: "begin", id: "c", generationId: generation.id },
                    { op: "setText", id: "c", text: "Changed by an output script", generation },
                ],
            },
        ]);
        chat.setChatMeta(ref, { note: "Typed while it ran" });
        if (withCopy) {
            const copy = { ...server.chat("c", "k")!, characterId: "c", id: "k" };
            expect(chat.hydrateChat(copy, { jobId: "J", streaming: [] })).toBe(false);
        }
        chat.endServerJob("J");
        expect(texts(chat.findChat(ref))).toEqual(["A", "B", "Streamed"]);
        return booted;
    }

    it.each([
        ["deletes", "a copy that met unsent work"],
        ["deletes", "no copy"],
        ["rewrites, for a plugin,", "a copy that met unsent work"],
    ])("%s a reply that ended with %s, though the server stored another text than it streamed", async (action, end) => {
        const { chat, ref, server, commit } = await endReply(end !== "no copy");
        if (action === "deletes") chat.removeMessages(ref, ["c"]);
        else chat.patchMessage(ref, "c", { data: "Rewritten" });
        commit();
        expect(server.texts("c", "k")).toEqual(action === "deletes" ? ["A", "B"] : ["A", "B", "Rewritten"]);
        expect(server.chat("c", "k")!.data.note).toBe("Typed while it ran");
    });

    it("names the text of an ended reply again after the read that brought it, also when the chat waits for the next read", async () => {
        const { chat, ref, server, commit, take } = await endReply(false);
        commit();
        const { characterId, id, data, revision } = { ...server.chat("c", "k")!, characterId: "c", id: "k" };
        chat.acceptRemoteChat({ characterId, id, data, revision });
        expect(texts(chat.findChat(ref))).toEqual(["A", "B", "Changed by an output script"]);

        const ops = [{ op: "setText" as const, id: "c", text: "Edited elsewhere" }];
        server.chatBatch([{ characterId, chatId: id, baseRevision: revision, ops }]);
        chat.setChatMeta(ref, { note: "Saved on the older revision" });
        commit();
        expect(chat.idleChatRefreshes()).toMatchObject([{ chatId: "k" }]);
        chat.removeMessages(ref, ["c"]);
        expect(take().groups[0].ops).toEqual([expectedRemoval("c", "Changed by an output script")]);
    });

    it("removes discontiguous ids in one op while preserving survivor order", async () => {
        const { chat, ref, server, take } = await boot();
        const record = server.chat("c", "k")!;
        chat.acceptRemoteChat({
            ...record,
            data: { ...record.data, message: ["a", "b", "c", "d", "e", "f", "g"].map((id) => m(id, id)) },
        });

        chat.removeMessagesUnasked(ref, ["f", "b", "d"]);

        expect(chat.findChat(ref)!.message).toEqual([m("a", "a"), m("c", "c"), m("e", "e"), m("g", "g")]);
        expect(take().groups.map((group) => group.ops)).toEqual([[{ op: "remove", ids: ["f", "b", "d"] }]]);
    });

    it.each([100, 10_000])(
        "shares one lazy index across 200 streamed tail updates in a %i-message chat",
        async (count) => {
            const { chat, ref, server } = await boot();
            const measurePositions = await observeMessagePositions();
            const before = measurePositions();
            chat.replaceChat(ref, {
                ...clone(chat.findChat(ref)!),
                message: Array.from({ length: count }, (_, index) => m(`row-${index}`, `text-${index}`, "char")),
            });
            expect(measurePositions(before)).toEqual({ builds: 0, lookups: 0 });
            const messageId = `row-${count - 1}`;
            expect(
                chat.applyServerGeneration(ref, { jobId: "J", messageId, generationId: "g", text: "reply-0", seq: 0 }),
            ).toBe(true);
            expect(measurePositions(before).builds).toBe(1);

            // A burst shares the stream buffer; later updates each get their own controlled frame.
            for (let seq = 1; seq < 200; seq++) {
                const lookups = measurePositions().lookups;
                const applied =
                    seq % 2 === 0
                        ? chat.applyServerGeneration(ref, {
                              jobId: "J",
                              messageId,
                              generationId: "g",
                              text: `reply-${seq}`,
                              seq,
                          })
                        : chat.applyServerGenerationChunk(ref, "J", {
                              type: "chunk",
                              epoch: server.store.epoch(),
                              messageId,
                              generationId: "g",
                              base: seq - 1,
                              seq,
                              keep: 0,
                              text: `reply-${seq}`,
                          });
                expect(applied).toBe(true);
                expect(measurePositions().lookups).toBeGreaterThan(lookups);
                if (seq < 10) {
                    expect(chat.findChat(ref)!.message[count - 1].data).toBe("reply-0");
                    expect(frames).toHaveLength(1);
                } else {
                    const beforeFrame = measurePositions();
                    frames.shift()!(0);
                    expect(measurePositions(beforeFrame).builds).toBe(0);
                    expect(chat.findChat(ref)!.message[count - 1].data).toBe(`reply-${seq}`);
                }
            }

            expect(chat.messagePositionOf(ref, messageId)).toBe(count - 1);
            expect(chat.heldMessageById(ref, messageId)).toMatchObject({ chatId: messageId, data: "reply-199" });
            expect(chat.findChat(ref)!.message[count - 2].data).toBe(`text-${count - 2}`);
            expect(measurePositions(before).builds).toBe(1);
        },
    );

    it("keeps the index across a tail append and rebuilds once after removal and chat replacement", async () => {
        const { chat, ref } = await boot();
        const measurePositions = await observeMessagePositions();
        const stream = (seq: number, text: string, jobId = "J", generationId = "g") =>
            chat.applyServerGeneration(ref, { jobId, generationId, messageId: "c", seq, text });
        const before = measurePositions();
        expect(stream(0, "first")).toBe(true);
        expect(measurePositions(before).builds).toBe(1);

        chat.appendMessage(ref, m("d", "D"));
        const appended = measurePositions();
        expect(stream(1, "after append")).toBe(true);
        frames.shift()!(0);
        expect(chat.messagePositionOf(ref, "c")).toBe(2);
        expect(chat.heldMessageById(ref, "c")!.data).toBe("after append");
        expect(chat.findChat(ref)!.message[3].data).toBe("D");
        expect(measurePositions(appended).builds).toBe(0);

        chat.removeMessagesUnasked(ref, ["a"]);
        const removed = measurePositions();
        expect(stream(2, "after removal")).toBe(true);
        frames.shift()!(0);
        expect(chat.messagePositionOf(ref, "c")).toBe(1);
        expect(texts(chat.findChat(ref))).toEqual(["B", "after removal", "D"]);
        expect(measurePositions(removed).builds).toBe(1);
        const missing = measurePositions();
        expect(chat.messagePositionOf(ref, "a")).toBe(-1);
        expect(measurePositions(missing)).toEqual({ builds: 0, lookups: 1 });

        chat.endServerJob("J");
        chat.replaceChat(ref, {
            ...clone(chat.findChat(ref)!),
            message: [m("b", "replacement B"), m("c", "replacement C", "char"), m("d", "replacement D")],
        });
        const replaced = measurePositions();
        expect(stream(0, "after replacement", "J2", "g2")).toBe(true);
        expect(chat.messagePositionOf(ref, "c")).toBe(1);
        expect(chat.heldMessageById(ref, "c")!.data).toBe("after replacement");
        expect(texts(chat.findChat(ref))).toEqual(["replacement B", "after replacement", "replacement D"]);
        expect(measurePositions(replaced).builds).toBe(1);
    });

    it("shares one rebuilt index with job hydration and patch tails while restoring newer streamed text", async () => {
        const { chat, ref, server } = await boot();
        const measurePositions = await observeMessagePositions();
        for (const messageId of ["a", "c"]) {
            chat.applyServerGeneration(ref, {
                jobId: "J",
                generationId: `g-${messageId}`,
                messageId,
                text: `live-${messageId}`,
                seq: 3,
            });
        }
        const streaming = ["a", "c"].map((messageId) => ({ messageId, generationId: `g-${messageId}`, seq: 1 }));
        server.chatBatch([
            {
                characterId: "c",
                chatId: "k",
                baseRevision: server.chat("c", "k")!.revision,
                ops: [{ op: "meta", set: { note: "server note" } }],
            },
        ]);
        const hydrated = measurePositions();
        expect(chat.hydrateChat(server.chat("c", "k")!, { jobId: "J", streaming })).toBe(true);
        expect(texts(chat.findChat(ref))).toEqual(["live-a", "B", "live-c"]);
        expect(measurePositions(hydrated).builds).toBe(1);
        expect(measurePositions(hydrated).lookups).toBeGreaterThanOrEqual(2);

        const baseRevision = chat.heldChatRevision(ref)!;
        server.chatBatch([
            {
                characterId: "c",
                chatId: "k",
                baseRevision,
                ops: [{ op: "append", messages: [m("d", "D")], anchor: { end: true } }],
            },
        ]);
        const patched = measurePositions();
        expect(
            chat.hydrateChatPatch(
                {
                    characterId: "c",
                    id: "k",
                    baseRevision,
                    revision: server.chat("c", "k")!.revision,
                    count: 4,
                    messages: [{ after: "c", message: m("d", "D") }],
                },
                { jobId: "J", streaming },
            ),
        ).toBe("applied");
        expect(measurePositions(patched).builds).toBe(1);
        expect(chat.messagePositionOf(ref, "d")).toBe(3);
        expect(chat.heldMessageById(ref, "c")!.data).toBe("live-c");
        expect(texts(chat.findChat(ref))).toEqual(["live-a", "B", "live-c", "D"]);
        expect(measurePositions(patched).builds).toBe(1);
    });

    it("rebuilds once after normalizing a new character's message ids", async () => {
        const { chat, records } = await boot();
        const measurePositions = await observeMessagePositions();
        const refN = { chaId: "n", chatId: "new-chat" };
        chat.installCharacterChats(
            "n",
            [
                {
                    id: "new-chat",
                    name: "New",
                    note: "",
                    localLore: [],
                    message: [
                        m("stable", "Stable"),
                        m("dup", "First duplicate"),
                        m("dup", "Second duplicate"),
                        m(undefined, "Missing id"),
                    ],
                },
            ],
            {},
        );
        records.insertCharacterRecords([{ chaId: "n", name: "N" }]);
        expect(chat.messagePositionOf(refN, "stable")).toBe(0);
        const before = measurePositions();
        chat.normalizeNewCharacter("n");
        expect(chat.messagePositionOf(refN, "stable")).toBe(0);
        expect(measurePositions(before).builds).toBe(1);
        expect(chat.heldMessageById(refN, "dup")!.data).toBe("First duplicate");
        const normalized = chat.findChat(refN)!;
        const renamed = normalized.message[2].chatId!;
        expect(renamed).not.toBe("dup");
        expect(chat.messagePositionOf(refN, renamed)).toBe(2);
        expect(chat.heldMessageById(refN, renamed)!.data).toBe("Second duplicate");
        expect(chat.heldMessageById(refN, normalized.message[3].chatId!)!.data).toBe("Missing id");
        expect(measurePositions(before).builds).toBe(1);
    });

    it.each(["create", "replace"] as const)(
        "rebuilds once when a server %s acknowledgment adopts a renamed message id",
        async (op) => {
            const { chat, ref, take, ack, server } = await boot();
            const measurePositions = await observeMessagePositions();
            const target = op === "create" ? { chaId: "c", chatId: "new-chat" } : ref;
            const data = {
                id: target.chatId,
                name: "Renamed",
                note: "",
                localLore: [],
                message: [m("stable", "Stable"), m("optimistic", "Renamed row", "char")],
            };
            if (op === "create") chat.createChat("c", data);
            else chat.replaceChat(target, data);
            const work = take();
            const result = applyWithRename(chat, server, work);
            const renamed = server.chat("c", target.chatId)!.data.message[1].chatId!;
            expect(renamed).not.toBe("optimistic");
            expect(chat.messagePositionOf(target, "stable")).toBe(0);
            expect(chat.heldMessageById(target, "optimistic")!.data).toBe("Renamed row");
            const before = measurePositions();
            ack(work, result);
            // This unchanged id must also see the structural invalidation.
            expect(chat.messagePositionOf(target, "stable")).toBe(0);
            expect(measurePositions(before).builds).toBe(1);
            expect(chat.messagePositionOf(target, renamed)).toBe(1);
            expect(chat.heldMessageById(target, renamed)).toMatchObject({ chatId: renamed, data: "Renamed row" });
            const edited = measurePositions();
            chat.setMessageText(target, renamed, "Edited under adopted id");
            expect(measurePositions(edited).builds).toBe(0);
            expect(chat.heldMessageById(target, renamed)!.data).toBe("Edited under adopted id");
            expect(measurePositions(before).builds).toBe(1);
            expect(chat.messagePositionOf(target, "optimistic")).toBe(-1);
        },
    );
});

describe("stream updates per frame", () => {
    // The frames the chat module asked for, run by hand (the timers are fake: the fallback waits).
    let frames: FrameRequestCallback[] = [];

    beforeEach(() => {
        frames = [];
        vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    const update = (seq: number, text: string, generationId = "g") => ({
        jobId: "J",
        messageId: "a",
        generationId,
        text,
        seq,
    });

    it("detaches without retiring a generation that a later hydration, accepted reply and chunk resume", async () => {
        const { chat, ref, server } = await boot();
        const job = { jobId: "J", streaming: [{ messageId: "a", generationId: "g", seq: 0 }] };
        expect(chat.hydrateChat(server.chat("c", "k")!, job)).toBe(true);
        expect(chat.applyServerGeneration(ref, update(1, "first stream"))).toBe(true);

        chat.detachServerJob("J");
        expect(chat.isMessageLocked(ref, "a")).toBe(false);
        expect(chat.hydrateChat(server.chat("c", "k")!, job)).toBe(true);
        expect(chat.applyServerGeneration(ref, update(2, "retaken"))).toBe(true);
        expect(
            chat.applyServerGenerationChunk(ref, "J", {
                type: "chunk",
                epoch: server.store.epoch(),
                messageId: "a",
                generationId: "g",
                base: 2,
                seq: 3,
                keep: 7,
                text: " live",
            }),
        ).toBe(true);
        frames.splice(0).forEach((frame) => frame(0));
        expect(chat.findChat(ref)!.message[0].data).toBe("retaken live");
        expect(chat.isMessageLocked(ref, "a")).toBe(true);
    });

    it("restores the last proven stored text on detach so the next feed text diff uses the server prefix", async () => {
        const { chat, ref, server } = await boot(await StoreBackedServer.create({ feed: true }));
        const stored = "stored ".repeat(SMALL_FEED_PATCH_BYTES);
        const streamed = "stream ".repeat(SMALL_FEED_PATCH_BYTES);
        const write = (text: string) =>
            server.chatBatch([
                {
                    characterId: "c",
                    chatId: "k",
                    baseRevision: server.chat("c", "k")!.revision,
                    ops: [{ op: "setText", id: "a", text }],
                },
            ]);
        chat.applyServerGeneration(ref, update(2, streamed));
        write(stored);
        expect(
            chat.hydrateChat(server.chat("c", "k")!, {
                jobId: "J",
                streaming: [{ messageId: "a", generationId: "g", seq: 1 }],
            }),
        ).toBe(true);
        expect(chat.findChat(ref)!.message[0].data).toBe(streamed);

        chat.detachServerJob("J");
        expect(chat.findChat(ref)!.message[0].data).toBe(stored);
        expect(chat.isChatStale(ref)).toBe(false);
        write(stored + "server suffix");
        const event = server.feedEvents.at(-1)!;
        if (event.type !== "change") throw new Error("expected the committed text change");
        const change = event.changes.chats[0];
        expect(change.rowDelta?.rowDiffs).toEqual([
            {
                id: "a",
                text: {
                    keep: stored.length,
                    text: "server suffix",
                    base: { length: stored.length, hash: textHash(stored) },
                },
            },
        ]);
        expect(chat.noteRemoteChat(ref, change.revision, change.rowDelta)).toBe("ignored");
        expect(chat.findChat(ref)!.message[0].data).toBe(stored + "server suffix");
        expect(server.texts("c", "k")).toEqual([stored + "server suffix", "B", "C"]);
        expect(chat.isChatStale(ref)).toBe(false);
    });

    it("marks the chat stale on detach when an ahead compact checkpoint leaves the stored text unknown", async () => {
        const { chat, ref, server } = await boot();
        const streaming = (seq: number) => [{ messageId: "a", generationId: "g", seq }];
        expect(chat.hydrateChat(server.chat("c", "k")!, { jobId: "J", streaming: streaming(0) })).toBe(true);
        chat.applyServerGeneration(ref, update(2, "checkpoint plus newer stream"));
        const baseRevision = server.chat("c", "k")!.revision;
        server.chatBatch([
            {
                characterId: "c",
                chatId: "k",
                baseRevision,
                ops: [{ op: "setText", id: "a", text: "checkpoint" }],
            },
        ]);
        expect(
            chat.hydrateChatPatch(
                {
                    characterId: "c",
                    id: "k",
                    baseRevision,
                    revision: server.chat("c", "k")!.revision,
                    count: 3,
                    messages: [{ after: null, id: "a", streamed: { generationId: "g", seq: 1 } }],
                },
                { jobId: "J", streaming: streaming(1) },
            ),
        ).toBe("applied");
        expect(chat.findChat(ref)!.message[0].data).toBe("checkpoint plus newer stream");
        expect(chat.isChatStale(ref)).toBe(false);
        chat.detachServerJob("J");
        expect(chat.isChatStale(ref)).toBe(true);
        expect(chat.isMessageLocked(ref, "a")).toBe(false);
    });

    it("retires an ended job's generation so even a later hydration cannot admit its late accepted reply", async () => {
        const { chat, ref, server } = await boot();
        const job = { jobId: "J", streaming: [{ messageId: "a", generationId: "g", seq: 0 }] };
        chat.hydrateChat(server.chat("c", "k")!, job);
        chat.applyServerGeneration(ref, update(1, "last stream"));
        chat.endServerJob("J");
        expect(chat.hydrateChat(server.chat("c", "k")!, job)).toBe(true);
        expect(chat.applyServerGeneration(ref, update(2, "late accepted"))).toBe(false);
        expect(chat.findChat(ref)!.message[0].data).toBe("A");
        expect(chat.isMessageLocked(ref, "a")).toBe(false);
    });

    it("writes a generation's first update at once, holds the later ones, and writes the newest at the next frame", async () => {
        const { chat, ref } = await boot();
        const text = () => chat.findChat(ref)!.message[0].data;
        expect(chat.applyServerGeneration(ref, update(0, "one"))).toBe(true);
        expect(text()).toBe("one");
        expect(chat.applyServerGeneration(ref, update(1, "one two"))).toBe(true);
        expect(chat.applyServerGeneration(ref, update(2, "one two three"))).toBe(true);
        expect(text()).toBe("one");
        expect(frames).toHaveLength(1);

        frames[0](0);
        expect(text()).toBe("one two three");
        // A frame that wrote asks for the next one; a frame with nothing held ends the window.
        expect(frames).toHaveLength(2);
        frames[1](0);
        expect(frames).toHaveLength(2);

        // With no frame pending, an update is written at once again.
        chat.applyServerGeneration(ref, update(3, "one two three four"));
        expect(text()).toBe("one two three four");
        expect(frames).toHaveLength(3);
    });

    it("writes a new generation's first update at once even inside a frame window", async () => {
        const { chat, ref } = await boot();
        const text = () => chat.findChat(ref)!.message[0].data;
        chat.applyServerGeneration(ref, update(0, "old"));
        chat.applyServerGeneration(ref, update(1, "old more"));
        chat.applyServerGeneration(ref, update(0, "continued", "g2"));
        expect(text()).toBe("continued");
        // The old generation's held update is not written over it.
        frames[0](0);
        expect(text()).toBe("continued");
    });

    it("keeps a held update through another chat's hydration and writes it before its job's end releases the lock", async () => {
        const { chat, ref } = await boot();
        const text = () => chat.findChat(ref)!.message[0].data;
        chat.applyServerGeneration(ref, update(0, "one"));
        chat.applyServerGeneration(ref, update(1, "one two"));
        chat.hydrateChat({
            characterId: "c",
            id: "other",
            revision: "r",
            data: { id: "other", message: [] } as any,
        });
        expect(text()).toBe("one");

        chat.endServerJob("J");
        expect(text()).toBe("one two");
        expect(chat.isMessageLocked(ref, "a")).toBe(false);
        // The frame that was asked for finds nothing held.
        frames[0](0);
        expect(text()).toBe("one two");
        expect(frames).toHaveLength(1);
    });

    it("writes a held update by the timer when no frame runs (a hidden tab)", async () => {
        const { chat, ref } = await boot();
        const text = () => chat.findChat(ref)!.message[0].data;
        chat.applyServerGeneration(ref, update(0, "one"));
        chat.applyServerGeneration(ref, update(1, "one two"));
        vi.advanceTimersByTime(249);
        expect(text()).toBe("one");
        vi.advanceTimersByTime(1);
        expect(text()).toBe("one two");
        // The frame that never ran does nothing when it finally does.
        frames[0](0);
        expect(text()).toBe("one two");
    });
});

describe("manual edit conflict retention", () => {
    it("retains a refused manual text edit as a recovery draft and reloads the continued reply", async () => {
        const { server, chat, ref, take, recover } = await boot();
        const capture = vi.fn();
        chat.chatJournal.setConflictListener(capture);
        chat.setMessageText(ref, "a", "My refused edit");
        const work = take();
        server.chatBatch([
            {
                characterId: "c",
                chatId: "k",
                baseRevision: server.chat("c", "k")!.revision,
                ops: [{ op: "setText", id: "a", text: "Continued elsewhere" }],
            },
        ]);
        const result = recover(work);
        expect(result.conflicts).toHaveLength(1);
        expect(chat.findChat(ref)!.message[0].data).toBe("Continued elsewhere");
        expect(JSON.stringify(capture.mock.calls)).toContain("My refused edit");
        expectNoChatWork(chat);
        expect(server.chat("c", "k")!.data.message[0].data).toBe("Continued elsewhere");
    });

    it("retains an ignored manual translation CAS as a conflict draft and shows the reload notice", async () => {
        const { server, chat, ref, commit } = await boot();
        const { alertReloadNotice } = await import("../../alert");
        const { language } = await import("src/lang");
        const capture = vi.fn();
        chat.chatJournal.setConflictListener(capture);
        const base = { text: "Initial", sourceHash: translationSourceHash("A"), targetLanguage: "ko", translatedAt: 1 };
        chat.setMessageTranslation(ref, "a", base);
        commit();
        const winner = { ...base, text: "Other editor", edited: true, translatedAt: 2 };
        server.chatBatch([
            {
                characterId: "c",
                chatId: "k",
                baseRevision: server.chat("c", "k")!.revision,
                ops: [{ op: "setTranslation", id: "a", translation: winner, expectTranslation: base }],
            },
        ]);
        const draft = { ...base, text: "My manual edit", edited: true, translatedAt: 3 };
        expect(chat.setMessageTranslation(ref, "a", draft, base)).toBe(true);
        const refused = commit();
        expect(refused.work.groups[0].ops).toEqual([
            { op: "setTranslation", id: "a", translation: draft, expectTranslation: base },
        ]);
        expect(refused.result.chats[0].translations).toEqual(["ignored"]);
        expect(capture).toHaveBeenCalledWith(
            expect.objectContaining({
                scope: "chat",
                layers: {
                    pending: expect.objectContaining({
                        ops: [
                            {
                                op: { op: "setTranslation", id: "a", translation: draft, expectTranslation: base },
                                before: { value: base },
                            },
                        ],
                    }),
                },
            }),
        );
        expect(alertReloadNotice).toHaveBeenCalledWith(language.translationEditStale);
        expect(chat.chatDiscardsSince(0)).toContain("c/k");
        expect(
            chat.finishIdleChatRefresh(
                server.store.readRefs([], { chats: [{ characterId: "c", id: "k" }] }).chats[0] as any,
            ),
        ).toBe(true);
        expect(chat.findChat(ref)!.message[0].translation).toEqual(winner);
        expectNoChatWork(chat);
    });
});
