// @vitest-environment node
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { ChatOp } from "../../../shared/chats.ts";
import { MAX_CANDIDATES_BYTES_PER_MESSAGE } from "../../../shared/rerollCandidates.ts";
import { createResourceStore, type ResourceStore } from "../data/resourceStore.ts";
import { createGenerationLock } from "../jobs/generationLock.ts";
import { CHECKPOINT_INTERVAL_MS } from "../prompt/runner.ts";
import { chat, createCharacter, group, kinds, registerChatStoreHooks, stores, tempDir } from "./chatStoreHarness.ts";
import { installSnapshot } from "./stagedRestore.ts";
import { api, deferred, job, patchProviders, providerState, readChat, seedCharacter } from "./promptRunnerHarness.ts";

registerChatStoreHooks();
afterEach(() => vi.restoreAllMocks());

function durableAttempt(text = "Original reply") {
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
    const reopen = () => {
        store.close();
        stores.splice(stores.indexOf(store), 1);
        // createResourceStore calls openChatSchema before exposing any reader.
        const recovered = createResourceStore({ file, kinds });
        stores.push(recovered);
        return recovered;
    };
    return { store, file, original, write, begin, reopen };
}
const reply = (store: ResourceStore) => chat(store, "k")!.data.message[0];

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
