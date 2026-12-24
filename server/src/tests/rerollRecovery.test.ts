// @vitest-environment node
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { ChatOp } from "../../../shared/chats.ts";
import type { Message } from "../../../shared/database.ts";
import { MAX_CANDIDATES_BYTES_PER_MESSAGE, MAX_MESSAGE_CANDIDATES } from "../../../shared/rerollCandidates.ts";
import { createResourceStore, type ResourceStore } from "../data/resourceStore.ts";
import { createGenerationLock } from "../jobs/generationLock.ts";
import { CHECKPOINT_INTERVAL_MS } from "../prompt/runner.ts";
import {
    chat,
    conflictsOf,
    createCharacter,
    group,
    kinds,
    messageIds,
    registerChatStoreHooks,
    stores,
    tempDir,
} from "./chatStoreHarness.ts";
import { installSnapshot } from "./stagedRestore.ts";
import {
    api,
    deferred,
    job,
    patchProviders,
    providerState,
    readChat,
    runnerFeed,
    runnerStore,
    seedCharacter,
} from "./promptRunnerHarness.ts";

registerChatStoreHooks();
afterEach(() => vi.restoreAllMocks());

function durableAttempt(text = "Original reply", fields: Partial<Message> = {}) {
    const file = path.join(tempDir(), "recovery.sqlite");
    const lock = createGenerationLock();
    const store = createResourceStore({ file, kinds, guard: lock });
    stores.push(store);
    const original = {
        role: "char" as const,
        chatId: "r",
        data: text,
        generationInfo: { model: "old", generationId: "old", context: { report: "Complete report" } },
        promptInfo: { promptName: "Original", promptText: [{ role: "system", content: "Full prompt" }] },
        ...fields,
    };
    store.applyChanges({
        ops: [createCharacter("c")],
        chats: [
            group("k", null, [
                {
                    op: "create",
                    chat: {
                        id: "k",
                        name: "Recovery",
                        message: [original],
                        scriptstate: { $own: "before", $shared: "before", $last: "before" },
                    } as never,
                },
            ]),
        ],
    });
    const token = "attempt";
    const control = { characterId: "c", chatId: "k", messageId: "r", generationId: "g" };
    lock.addToken(token);
    lock.acquire(control, { token, jobId: "job", generationId: "g" });
    const write = (ops: ChatOp[], own = false) =>
        store.applyChanges(
            { chats: [group("k", store.chatRevision("c", "k"), ops)] },
            own ? { jobToken: token } : undefined,
        );
    const begin = () =>
        store.applyChanges(
            {
                chats: [
                    group("k", store.chatRevision("c", "k"), [
                        { op: "begin", id: "r", generationId: "g" },
                        { op: "setText", id: "r", text: "", generation: { id: "g", seq: 1 } },
                        {
                            op: "meta",
                            merge: {
                                scriptstate: { $own: "attempt", $shared: "attempt", $last: "attempt", $new: "attempt" },
                            },
                        },
                    ]),
                ],
            },
            { jobToken: token, rerollAttempt: { ...control, action: "begin" } },
        );
    /** The job is over, and neither of its closing writes could be stored. */
    const end = () => {
        lock.endJob(token);
        store.dropRerollAttempts(token);
    };
    const reopen = () => {
        store.close();
        stores.splice(stores.indexOf(store), 1);
        // createResourceStore calls openChatSchema before exposing any reader.
        const recovered = createResourceStore({ file, kinds });
        stores.push(recovered);
        return recovered;
    };
    return { store, file, original, write, begin, end, reopen };
}
const reply = (store: ResourceStore) => chat(store, "k")!.data.message[0];
const variables = (store: ResourceStore) => chat(store, "k")!.data.scriptstate;
/** The payloads of the journal as stored, each replaced by `damaged` when that is given. */
const journal = (file: string, damaged?: string) => {
    const db = new DatabaseSync(file);
    try {
        if (damaged !== undefined) db.prepare("UPDATE chatRerollAttempts SET payload = ?").run(damaged);
        return db
            .prepare("SELECT payload FROM chatRerollAttempts")
            .all()
            .map(({ payload }) => payload as string);
    } finally {
        db.close();
    }
};

describe("durable in-place reroll recovery", () => {
    it.each([false, true])(
        "refuses to open missing metadata even with a fresh summary (pending reroll %s)",
        (pending) => {
            const h = durableAttempt();
            if (pending) h.begin();
            const db = new DatabaseSync(h.file);
            try {
                const journal = () => db.prepare("SELECT * FROM chatRerollAttempts").all();
                const original = journal();
                expect(original).toHaveLength(pending ? 1 : 0);
                const meta = db.prepare("SELECT chatSeq, meta FROM chatMetadata").get()!;
                db.exec("DELETE FROM chatMetadata");
                expect(h.reopen).toThrow(/missing metadata/i);
                expect(journal()).toEqual(original);
                db.prepare("INSERT INTO chatMetadata (chatSeq, meta) VALUES (?, ?)").run(meta.chatSeq, meta.meta);
            } finally {
                db.close();
            }
            const recovered = createResourceStore({ file: h.file, kinds });
            stores.push(recovered);
            expect(reply(recovered)).toEqual(h.original);
        },
    );

    it("restores the complete reply and attempt-owned variables together on reopen, retaining foreign writes", () => {
        const h = durableAttempt();
        h.begin();
        h.write([
            { op: "meta", merge: { scriptstate: { $shared: "foreign", $last: "foreign", $unrelated: "foreign" } } },
        ]);
        h.write([{ op: "meta", merge: { scriptstate: { $shared: "attempt again" } } }], true);
        expect(reply(h.store).data).toBe("");
        const recovered = h.reopen();
        expect(reply(recovered)).toEqual(h.original);
        expect(chat(recovered, "k")!.data.scriptstate).toEqual({
            $own: "before",
            $shared: "foreign",
            $last: "foreign",
            $unrelated: "foreign",
        });
        const db = new DatabaseSync(h.file);
        try {
            expect(db.prepare("SELECT count(*) AS n FROM chatRerollAttempts").get()).toEqual({ n: 0 });
        } finally {
            db.close();
        }
    });

    it("restores a reply larger than the candidate-list trim cap after an interrupted attempt", () => {
        const h = durableAttempt("x".repeat(MAX_CANDIDATES_BYTES_PER_MESSAGE + 1));
        h.begin();
        expect(reply(h.store).data).toBe("");
        const recovered = h.reopen();
        expect(reply(recovered)).toEqual(h.original);
        expect(chat(recovered, "k")!.data.scriptstate).toEqual({ $own: "before", $shared: "before", $last: "before" });
    });

    it("refuses begin before clearing the reply when its durable payload exceeds the recovery budget", () => {
        const h = durableAttempt();
        const before = chat(h.store, "k");
        const byteLength = Buffer.byteLength;
        // Model the byte-accounting boundary without allocating a 64 MiB fixture.
        vi.spyOn(Buffer, "byteLength").mockImplementation((value, encoding) =>
            typeof value === "string" && value.startsWith('{"message":') && value.includes('"entries":')
                ? 64 * 1024 * 1024 + 1
                : byteLength(value, encoding),
        );
        expect(h.begin).toThrow(/durable recovery budget/);
        expect(chat(h.store, "k")).toEqual(before);
    });

    it("refuses a concurrent begin while the first recovery attempt is unsettled", () => {
        const h = durableAttempt();
        h.begin();
        const during = chat(h.store, "k");
        expect(h.begin).toThrow(/unsettled recovery attempt/);
        expect(chat(h.store, "k")).toEqual(during);
        expect(reply(h.reopen())).toEqual(h.original);
    });

    it.each(["blank", "partial"] as const)(
        "applies unfinished reroll journals during snapshot restore when the message is %s",
        async (phase) => {
            const h = durableAttempt();
            h.begin();
            if (phase === "partial") {
                h.write([{ op: "setText", id: "r", text: "Half streamed", generation: { id: "g", seq: 2 } }], true);
                expect(reply(h.store).data).toBe("Half streamed");
            }
            h.write([
                { op: "meta", merge: { scriptstate: { $shared: "foreign", $last: "foreign", $unrelated: "foreign" } } },
            ]);
            h.write([{ op: "meta", merge: { scriptstate: { $shared: "attempt again" } } }], true);

            const snapFile = path.join(tempDir(), `mid-reroll-${phase}.sqlite`);
            await h.store.backupTo(snapFile);
            await installSnapshot(h.store, snapFile, kinds);

            expect(reply(h.store)).toEqual(h.original);
            expect(chat(h.store, "k")!.data.scriptstate).toEqual({
                $own: "before",
                $shared: "foreign",
                $last: "foreign",
                $unrelated: "foreign",
            });
            const db = new DatabaseSync(h.file, { readOnly: true });
            try {
                expect(db.prepare("SELECT generationFinal FROM messages WHERE id = 'r'").get()).toEqual({
                    generationFinal: 1,
                });
                expect(db.prepare("SELECT count(*) AS n FROM chatRerollAttempts").get()).toEqual({ n: 0 });
            } finally {
                db.close();
            }
        },
    );
});

describe("a reroll whose job ended without a closing write", () => {
    const restored = { $own: "before", $shared: "before", $last: "before" };
    const edited = {
        data: "My own words",
        candidates: [{ data: "Original reply", generationInfo: { model: "old" } }, { data: "My own words" }],
        selected: 1,
    };
    const candidates = [
        { id: "a", data: "First reply" },
        { id: "b", data: "Original reply" },
    ];
    const unsettled = (...args: Parameters<typeof durableAttempt>) => {
        const h = durableAttempt(...args);
        h.begin();
        h.end();
        return h;
    };
    const writeTo = (store: ResourceStore, ops: ChatOp[]) =>
        store.applyChanges({ chats: [group("k", store.chatRevision("c", "k"), ops)] });
    const typed: ChatOp = { op: "setText", id: "r", text: "My own words" };
    const select = (store: ResourceStore, candidateId: string): ChatOp => ({
        op: "selectCandidate",
        messageId: "r",
        candidateId,
        expect: { candidatesRevision: reply(store).candidatesRevision ?? 0 },
    });
    /** Settling prepares its statements when it runs; those of a write exist since the store opened. */
    const withoutSettling = (write: () => unknown) => {
        const failing = [
            vi.spyOn(console, "warn").mockReturnValue(),
            vi.spyOn(DatabaseSync.prototype, "prepare").mockImplementation(() => {
                throw new Error("The disk is full");
            }),
        ];
        write();
        for (const spy of failing) spy.mockRestore();
    };

    it("gets its reply back before the chat's next write, whose variable stays", () => {
        const h = unsettled();
        const preview = () =>
            h.store.readRefs([], { chatSummaryCollections: ["c"] }).chatSummaryCollections![0].chats[0]
                .lastMessagePreview;
        expect(preview()).not.toBe("Original reply");
        const withdrawals = h.store.withdrawals();
        h.write([{ op: "meta", merge: { scriptstate: { $own: "later" } } }]);
        // Nobody took anything back, so a request sent before may be renewed.
        expect.soft(h.store.withdrawals()).toBe(withdrawals);
        // The reroll is over: its late checkpoint no longer lands.
        h.write([{ op: "setText", id: "r", text: "Late", generation: { id: "g", seq: 9 } }]);
        expect.soft(preview()).toBe("Original reply");
        expect.soft(reply(h.store)).toEqual(h.original);
        expect.soft(variables(h.store)).toEqual({ ...restored, $own: "later" });
        const reopened = h.reopen();
        expect(reply(reopened)).toEqual(h.original);
        expect(variables(reopened)).toEqual({ ...restored, $own: "later" });
    });

    it("keeps the original as a candidate of the unfinished reply when that is edited", () => {
        const h = unsettled();
        h.write([typed]);
        expect.soft(reply(h.store)).toMatchObject(edited);
        expect.soft(variables(h.store)).toEqual(restored);
        const reopened = h.reopen();
        expect(reply(reopened)).toMatchObject(edited);
        expect(variables(reopened)).toEqual(restored);
    });

    it("keeps the original in its own slot when the next write switches to another candidate", () => {
        const h = unsettled("Original reply", { candidates, selected: 1 });
        h.write([select(h.store, "a")]);
        expect(reply(h.store)).toMatchObject({ data: "First reply", candidates, selected: 0 });
    });

    it.each(["in the same write", "while neither write could settle"])(
        "keeps text typed over the unfinished reply when another candidate is chosen %s",
        (when) => {
            const h = unsettled("Original reply", { candidates, selected: 1 });
            if (when === "in the same write") h.write([typed, select(h.store, "a")]);
            else {
                withoutSettling(() => h.write([typed]));
                withoutSettling(() => h.write([select(h.store, "a")]));
                h.write([{ op: "meta", set: { name: "Renamed" } }]);
            }
            expect(reply(h.store)).toMatchObject({
                data: "First reply",
                candidates: [...candidates, { data: "My own words" }],
                selected: 0,
            });
        },
    );

    it.each(["", "Original reply"])("adds no candidate for the text %j left in the original's slot", (text) => {
        const h = unsettled("Original reply", { candidates, selected: 1 });
        h.write([{ op: "setText", id: "r", text }, select(h.store, "a")]);
        expect(reply(h.store)).toMatchObject({ data: "First reply", candidates, selected: 0 });
    });

    it("keeps the typed text in the original's slot while the size limit has no room for both", () => {
        const long = { id: "b", data: "o".repeat(120 * 1024) };
        const text = "t".repeat(80 * 1024);
        const h = unsettled(long.data, { candidates: [candidates[0], long], selected: 1 });
        h.write([{ op: "setText", id: "r", text }]);
        h.write([select(h.store, "a")]);
        h.write([{ op: "meta", set: { name: "Renamed" } }]);
        expect(reply(h.store).candidates).toMatchObject([candidates[0], { id: "b", data: text }]);
        expect(journal(h.file)).toHaveLength(1);
        h.write([select(h.store, "b")]);
        h.write([typed]);
        expect(reply(h.store)).toMatchObject({
            data: "My own words",
            candidates: [candidates[0], long, { data: "My own words" }],
            selected: 2,
        });
        expect(journal(h.file)).toEqual([]);
    });

    it.each([
        ["alone", []],
        ["after an edit in the same write", [typed]],
    ] as [string, ChatOp[]][])(
        "refuses the first removal of the unfinished reply %s, so its original is seen before it goes",
        (_name, before) => {
            const h = unsettled();
            const remove = () => h.write([...before, { op: "remove", ids: ["r"] }]);
            expect(conflictsOf(remove)).toMatchObject([{ kind: "chat", id: "k" }]);
            expect(reply(h.store)).toEqual(h.original);
            remove();
            expect(messageIds(h.store, "k")).toEqual([]);
        },
    );

    const saved = JSON.stringify({ role: "char", chatId: "r", data: "Text" });
    const tooLarge = '["$own",{"before":1e999,"left":{"value":"attempt"},"last":"job"}]';
    describe.each([
        ["no JSON", "{"],
        ["no variables", JSON.stringify({ message: saved })],
        ["a variable no chat can store", `{"message":${JSON.stringify(saved)},"entries":[${tooLarge}]}`],
        ["an original that is not JSON", JSON.stringify({ message: "{", entries: [] })],
        ["an original that is not this reply", JSON.stringify({ message: "5", entries: [] })],
    ])("whose journal row holds %s", (_name, payload) => {
        it("does not stop the store from opening, and the row goes once the reply was written over", () => {
            const h = unsettled();
            withoutSettling(() => h.write([typed]));
            journal(h.file, payload);
            const warn = vi.spyOn(console, "warn").mockReturnValue();
            expect(reply(h.reopen()).data).toBe("My own words");
            expect(warn).toHaveBeenCalledOnce();
            expect(journal(h.file)).toEqual([]);
        });

        it("keeps the row while the reply is unfinished, and the reply can still be written over", () => {
            const h = unsettled();
            journal(h.file, payload);
            vi.spyOn(console, "warn").mockReturnValue();
            const store = h.reopen();
            expect(reply(store).data).toBe("");
            expect(journal(h.file)).toEqual([payload]);
            writeTo(store, [typed]);
            expect(reply(store).data).toBe("My own words");
            expect(journal(h.file)).toEqual([]);
        });
    });

    describe.each(["the next write", "open", "snapshot restore"] as const)(
        "that a write could not settle",
        (recovery) => {
            const recovered = async (ops: ChatOp[], ...args: Parameters<typeof durableAttempt>) => {
                const h = unsettled(...args);
                withoutSettling(() => h.write(ops));
                expect(reply(h.store).data).not.toBe("Original reply");
                if (recovery === "open") return { h, store: h.reopen() };
                if (recovery === "the next write") h.write([{ op: "meta", set: { name: "Renamed" } }]);
                else {
                    const file = path.join(tempDir(), "unsettled.sqlite");
                    await h.store.backupTo(file);
                    await installSnapshot(h.store, file, kinds);
                }
                return { h, store: h.store };
            };

            it(`gets its reply back on ${recovery}, and the write's variable stays`, async () => {
                const { h, store } = await recovered([{ op: "meta", merge: { scriptstate: { $own: "later" } } }]);
                expect.soft(variables(store)).toEqual({ ...restored, $own: "later" });
                expect(reply(store)).toEqual(h.original);
            });

            it(`keeps the write's text on ${recovery}, with the original as a candidate`, async () => {
                const { store } = await recovered([typed]);
                expect.soft(variables(store)).toEqual(restored);
                expect(reply(store)).toMatchObject(edited);
            });

            it(`gets its variables back on ${recovery} when its original has no room beside the write's text`, async () => {
                const { store } = await recovered([typed], "x".repeat(MAX_CANDIDATES_BYTES_PER_MESSAGE + 1));
                expect.soft(variables(store)).toEqual(restored);
                expect(reply(store).data).toBe("My own words");
            });
        },
    );

    it("drops another candidate than the original when an edit makes one too many", () => {
        const candidates = Array.from({ length: MAX_MESSAGE_CANDIDATES }, (_, index) => ({
            id: `c${index}`,
            data: index === 0 ? "Original reply" : `Reply ${index}`,
        }));
        const h = unsettled("Original reply", { candidates, selected: 0 });
        h.write([typed]);
        const kept = reply(h.store).candidates!.map(({ data }) => data);
        expect(kept).toHaveLength(MAX_MESSAGE_CANDIDATES);
        expect(kept.slice(-2)).toEqual(["Original reply", "My own words"]);
    });

    it("keeps the original rather than copies of large variables", () => {
        const large = { $own: "x".repeat(50 * 1024) };
        const h = unsettled("Original reply", { scriptstateCheckpoint: { before: large, after: large } });
        h.write([typed]);
        expect(reply(h.store)).toMatchObject(edited);
        expect(reply(h.store).scriptstateCheckpoint).toBeUndefined();
    });

    it("restores the variables at once when the original waits for room, and leaves later ones alone", () => {
        const h = unsettled("o".repeat(150 * 1024));
        const text = "t".repeat(60 * 1024);
        h.write([{ op: "setText", id: "r", text }]);
        expect.soft(variables(h.store)).toEqual(restored);
        const revision = h.store.chatRevision("c", "k");
        const store = h.reopen();
        expect(store.chatRevision("c", "k")).toBe(revision);
        expect(reply(store).data).toBe(text);
        expect(journal(h.file).map((payload) => JSON.parse(JSON.parse(payload).message))).toEqual([h.original]);
        // A later reply leaves the value that the reroll had left.
        writeTo(store, [{ op: "meta", merge: { scriptstate: { $own: "attempt" } } }]);
        writeTo(store, [typed]);
        expect(reply(store)).toMatchObject({
            ...edited,
            candidates: [{ data: h.original.data }, { data: "My own words" }],
        });
        expect(variables(store)).toEqual({ ...restored, $own: "attempt" });
    });

    describe("in the runner", () => {
        const checkpoint = { before: { $x: "0" }, after: { $x: "1" } };
        const failedReroll = async (fields: Partial<Message> = {}) => {
            await patchProviders({ useStreaming: false, inlayErrorResponse: false, requestRetrys: 0 });
            const chaId = await seedCharacter({
                name: "Again",
                messages: [
                    { role: "user", chatId: "u", data: "Question" },
                    {
                        role: "char",
                        chatId: "r",
                        data: "Original reply.",
                        scriptstateCheckpoint: checkpoint,
                        ...fields,
                    },
                ],
                chat: { scriptstate: checkpoint.after },
            });
            const apply = runnerStore.applyChanges;
            const writes = vi.spyOn(runnerStore, "applyChanges").mockImplementation((changes, options) => {
                if (options?.rerollAttempt?.action === "rollback") throw new Error("The disk is full");
                return apply(changes, options);
            });
            providerState.mode = { chunks: [], delayMs: 0, status: 500 };
            const failed = await job("reroll", chaId, { rerollMessageId: "r" });
            writes.mockRestore();
            expect(failed.terminal?.type).toBe("error");
            const { data } = await readChat(chaId);
            expect([data.message[1].data, data.scriptstate]).toEqual(["", checkpoint.before]);
            providerState.mode = { chunks: ["New reply."], delayMs: 0 };
            return chaId;
        };

        it("is rerolled in place again, with the original as a candidate", async () => {
            const chaId = await failedReroll();
            const again = await job("reroll", chaId, { rerollMessageId: "r" });
            expect(again.terminal).toMatchObject({ type: "done", messageId: "r" });
            expect((await readChat(chaId)).data.message[1]).toMatchObject({
                data: "New reply.",
                candidates: [{ data: "Original reply." }, { data: "New reply." }],
                selected: 1,
            });
            // The tab holds the chat from before the original came back: a patch would not fit its copy.
            const chats = again.events.filter(({ type, kind }) => type === "chatPatch" || kind === "chats");
            expect(chats[0]).toMatchObject({ type: "resource", id: "k" });
        });

        it("gives an edited reply the variables and the checkpoint of the original", async () => {
            const chaId = await failedReroll();
            const { revision } = await readChat(chaId);
            runnerStore.applyChanges({
                chats: [group("k", revision, [{ op: "setText", id: "r", text: "My own words." }], chaId)],
            });
            const { data } = await readChat(chaId);
            expect(data.scriptstate).toEqual(checkpoint.after);
            expect(data.message[1]).toMatchObject({
                data: "My own words.",
                scriptstateCheckpoint: checkpoint,
                candidates: [{ data: "Original reply." }, { data: "My own words." }],
            });
        });

        it("gives text typed before another candidate was chosen the variables of the original", async () => {
            const chaId = await failedReroll({
                candidates: [
                    { id: "a", data: "First reply." },
                    { id: "b", data: "Original reply.", scriptstateAfter: checkpoint.after },
                ],
                selected: 1,
            });
            const { revision, data } = await readChat(chaId);
            const { candidatesRevision = 0 } = data.message[1];
            runnerStore.applyChanges({
                chats: [
                    group(
                        "k",
                        revision,
                        [
                            { op: "setText", id: "r", text: "My own words." },
                            { op: "selectCandidate", messageId: "r", candidateId: "a", expect: { candidatesRevision } },
                        ],
                        chaId,
                    ),
                ],
            });
            const settled = (await readChat(chaId)).data;
            expect(settled.scriptstate).toEqual(checkpoint.after);
            expect(settled.message[1].candidates).toMatchObject([
                { data: "First reply." },
                { data: "Original reply.", scriptstateAfter: checkpoint.after },
                { data: "My own words.", scriptstateAfter: checkpoint.after },
            ]);
        });

        it("refuses the first reroll that would remove the turn, and publishes the original", async () => {
            const chaId = await failedReroll();
            const published: unknown[] = [];
            onTestFinished(
                runnerFeed.subscribe((event) => {
                    if (event.type === "change") published.push(...event.changes.chats);
                }),
            );
            const chatRevision = (await readChat(chaId)).revision;
            const refused = await job("reroll", chaId, {}, { chatRevision });
            expect(refused).toMatchObject({ status: 409, body: { error: "stale" } });
            const { revision, data } = await readChat(chaId);
            expect(data.message[1].data).toBe("Original reply.");
            expect(published).toMatchObject([{ characterId: chaId, id: "k", revision }]);
        });
    });
});

it("keeps the preceding reply and its variable changes when rerolling after a branch marker", async () => {
    const first = { role: "char", chatId: "a", saying: "speaker", data: "First reply." };
    const before = { $x: "first" };
    const after = { $x: "second" };
    const chaId = await seedCharacter({
        name: "Branch",
        messages: [
            { role: "user", chatId: "u", data: "Question" },
            first,
            { ...first, chatId: "b", data: "Second reply.", scriptstateCheckpoint: { before, after } },
            {
                role: "char",
                chatId: "branch",
                data: "{{specialcomment::branchedfrom::source::Source::b::}}",
                isComment: true,
                disabled: true,
            },
        ],
        chat: { scriptstate: after },
    });
    providerState.mode = { chunks: ["Replacement."], delayMs: 0 };
    const result = await job("reroll", chaId);
    expect(result.terminal?.type).toBe("done");
    const saved = (await readChat(chaId)).data;
    expect(saved.message).toMatchObject([
        { chatId: "u" },
        first,
        { data: "Replacement.", scriptstateCheckpoint: { before } },
    ]);
    expect(saved.scriptstate).toEqual(before);
});

describe("candidate eviction at reroll commit", () => {
    it.each(["abort", "failure", "commit"] as const)(
        "keeps all 16 original candidates until %s and retains full rollback metadata",
        async (ending) => {
            await patchProviders({
                useStreaming: true,
                halfStreaming: false,
                inlayErrorResponse: false,
                requestRetrys: 0,
            });
            const candidates = Array.from({ length: 16 }, (_, i) => ({ id: `candidate-${i}`, data: `Reply ${i}` }));
            const chaId = await seedCharacter({
                name: "Recovery",
                messages: [
                    { role: "user", chatId: "u", data: "Question" },
                    {
                        role: "char",
                        chatId: "r",
                        data: "Reply 15",
                        candidates,
                        selected: 15,
                        generationInfo: { model: "old", generationId: "old", context: { report: "Complete report" } },
                        promptInfo: {
                            promptName: "Original",
                            promptText: [{ role: "system", content: "Full prompt" }],
                        },
                    },
                ],
            });
            const original = (await readChat(chaId)).data.message[1];
            const requested = deferred<void>();
            const startStream = deferred<void>();
            const firstChunk = deferred<void>();
            const finishStream = deferred<void>();
            providerState.mode = {
                chunks: ["Replace", "ment"],
                holdBeforeChunk: { index: 1, until: finishStream.promise },
                delayMs: 0,
                ...(ending === "failure" ? { status: 500 } : {}),
            };
            providerState.onRequest = async () => {
                requested.resolve();
                await startStream.promise;
            };
            const accepted = deferred<string>();
            const pending = job(
                "reroll",
                chaId,
                { rerollMessageId: "r" },
                {
                    onChunk: () => firstChunk.resolve(),
                    onEvent(event) {
                        if (event.type === "accepted") accepted.resolve(event.jobId);
                    },
                },
            );
            onTestFinished(async () => {
                startStream.resolve();
                finishStream.resolve();
                providerState.onRequest = null;
                try {
                    await pending;
                } finally {
                    vi.useRealTimers();
                }
            });
            const expectOriginalCandidates = async (text: string) => {
                const during = (await readChat(chaId)).data.message[1];
                expect(during.data).toBe(text);
                expect(during.candidates).toEqual(original.candidates);
                expect(during.selected).toBe(original.selected);
                expect(during.candidatesRevision).toBe(original.candidatesRevision);
            };
            await Promise.race([requested.promise, pending]);
            await expectOriginalCandidates("");
            if (ending === "abort")
                expect(
                    (await api(`/api/generations/${await accepted.promise}?clientId=tab`, { method: "DELETE" })).status,
                ).toBe(200);
            if (ending === "commit") vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
            startStream.resolve();
            if (ending === "commit") {
                await Promise.race([firstChunk.promise, pending]);
                await vi.advanceTimersByTimeAsync(CHECKPOINT_INTERVAL_MS);
                await expectOriginalCandidates("Replace");
            }
            finishStream.resolve();
            const result = await pending;
            const final = (await readChat(chaId)).data.message[1];
            if (ending === "commit") {
                expect(result.terminal?.type).toBe("done");
                expect(final.candidates).toHaveLength(16);
                expect(final.selected).toBe(15);
                expect(
                    final.candidates.slice(0, -1).map(({ id, data }: { id: string; data: string }) => ({ id, data })),
                ).toEqual(candidates.slice(1));
                expect(final.candidates.at(-1).data).toBe("Replacement");
                expect(final.candidatesRevision).toBe((original.candidatesRevision ?? 0) + 1);
            } else {
                expect(result.terminal?.type).toBe("error");
                expect(final).toEqual(original);
            }
        },
    );
});
