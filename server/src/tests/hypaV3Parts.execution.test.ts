// @vitest-environment node
import { describe, expect, it } from "vitest";
import { mergeHypaV3SelectionWrite, mergeHypaV3Write } from "../../../shared/memory.ts";
import type { OpenAIChat } from "../../../shared/openai.ts";
import {
    createHypaV3SourceValidator,
    executeHypaV3Plan,
    hypaV3SourceHash,
    type HypaV3CurrentSource,
    type HypaV3EntrySource,
    type HypaV3PlannedWindow,
    selectHypaV3,
} from "../prompt/memory/hypav3.ts";
import { makeChats } from "./fixtures/memory/scenarios.ts";
import {
    EXPERIMENTAL_HOOKED,
    fakeStore,
    flatScenario,
    HOOKED_PRESET,
    registerHypaV3ConsoleHooks,
    setUp,
    stored,
} from "./hypaV3PartsHarness.ts";

registerHypaV3ConsoleHooks();

/** The chat as stored, for a validator: one message per history entry, in order. */
type StoredMessage = { chatId: string | undefined; data: string; disabled?: boolean | "allBefore" };
const messagesOf = (chats: OpenAIChat[]): StoredMessage[] =>
    chats.map((chat) => ({ chatId: chat.memo, data: chat.content }));
const messageSources = (messages: StoredMessage[]): HypaV3EntrySource[] =>
    messages.map((message) => ({ kind: "message", id: message.chatId, textHash: hypaV3SourceHash(message.data) }));
const currentOf = (messages: StoredMessage[], greeting?: string, fmIndex: number | undefined = -1) => ({
    messages,
    fmIndex,
    greeting,
});

/** A budget of 30 so that 160 incoming (160 − 50 + 30 = 140) plans exactly two windows. */
const EXPERIMENTAL_TWO_WINDOWS = { ...EXPERIMENTAL_HOOKED, memoryTokensRatio: 0.3 };

/** A deferred per summary request from index `from` on: `release(index)` lets that answer through. */
function holds(expected: number, from = 0) {
    const releases = new Map<number, () => void>();
    let started: () => void = () => {};
    const allStarted = new Promise<void>((resolve) => {
        started = resolve;
    });
    const hold = (index: number) =>
        new Promise<void>((resolve) => {
            if (index < from) {
                return resolve();
            }
            releases.set(index, resolve);
            if (releases.size === expected) {
                started();
            }
        });
    const release = async (index: number) => {
        releases.get(index)!();
        await new Promise<void>((resolve) => setImmediate(resolve));
    };
    return { hold, allStarted, release };
}

describe("execution with hooks: checkpoints", () => {
    it("checkpoints new summaries after a disabled boundary without overwriting its edited summary", async () => {
        const chats = makeChats(14);
        const edited = stored(["m0", "m1"], "Human-edited summary.");
        const scenario = flatScenario("hidden-checkpoint-boundary", 220, {
            chats: chats.filter((m) => m.memo !== "m1"),
            room: {
                message: messagesOf(chats).map((m) => ({ ...m, role: "user", disabled: m.chatId === "m1" })),
                hypaV3Data: { summaries: [edited] },
            },
        });
        const { host, prepared, plan } = await setUp(scenario);
        expect(prepared.coverageAhead).toBe(false);
        expect(prepared.startIdx).toBe(1);
        expect(plan.windows[0].includedMemos).toEqual(["m2", "m3"]);
        const { store, checkpoint } = fakeStore(prepared.snapshot);
        const execution = await executeHypaV3Plan(host, prepared, plan, { checkpoint });
        expect(execution.endReason).toBe("complete");
        expect(store.commits).toBeGreaterThan(0);
        expect(store.value!.summaries[0]).toEqual(edited);
        expect(store.value!.summaries[1].chatMemos).toEqual(["m2", "m3"]);
    });

    it.each([
        { mode: "standard", preset: HOOKED_PRESET },
        { mode: "experimental", preset: EXPERIMENTAL_HOOKED },
    ])(
        "generates only uncovered $mode windows after preserved summaries lose their last messages",
        async ({ preset }) => {
            const chats = makeChats(14).filter((m) => m.memo !== "m3" && m.memo !== "m4");
            const summaries = [
                stored(["m0", "m1"], "First"),
                stored(["m2", "m3"], "Partly deleted"),
                stored(["m4"], "Fully deleted"),
            ];
            const scenario = flatScenario("preserved-sources", 130, {
                preset: { ...preset, preserveOrphanedMemory: true },
                chats,
                room: {
                    message: messagesOf(chats),
                    hypaV3Data: { summaries },
                },
            });
            const { host, prepared, plan } = await setUp(scenario, {
                prepare: { deferStored: true, responseCorrection: false },
            });
            expect(prepared.coverageAhead).toBe(false);
            expect(prepared.coverage).toEqual({ startIdx: 3, deferredTokens: 0 });
            expect(prepared.startIdx).toBe(3);
            expect(plan.windows[0].includedMemos).toEqual(["m5", "m6"]);
            const { store, checkpoint } = fakeStore(prepared.snapshot);
            const execution = await executeHypaV3Plan(host, prepared, plan, { checkpoint, sequential: true });
            expect(execution.endReason).toBe("complete");
            expect(store.value!.summaries.slice(0, 3)).toEqual(summaries);
            expect(store.value!.summaries[3].chatMemos).toEqual(["m5", "m6"]);
        },
    );

    // Three stored summaries over m0..m5 (60 tokens of prefix), 220 incoming: 220 − 50 − 60 + 40 = 150,
    // so three windows (m6..m11) reach the 100 target.
    const withStored = (name: string, currentTokens = 220) =>
        flatScenario(name, currentTokens, {
            room: {
                hypaV3Data: {
                    summaries: [stored(["m0", "m1"], "A"), stored(["m2", "m3"], "B"), stored(["m4", "m5"], "C")],
                },
            },
        });

    it("saves each summary onto the stored value through a baseline that is the last committed candidate, so edits saved between checkpoints and the selection survive the final write", async () => {
        const scenario = withStored("v3-three-checkpoints");
        const { world, host, prepared, plan } = await setUp(scenario);
        expect(plan.windows.map((window) => window.needsLlm)).toEqual([true, true, true]);
        const { store, checkpoint } = fakeStore(prepared.snapshot);
        let edited = false;
        const execution = await executeHypaV3Plan(host, prepared, plan, {
            checkpoint: (write) => {
                const outcome = checkpoint(write);
                if (store.commits === 1 && !edited) {
                    // Saved between the first and the second checkpoint: a text edit, a middle deletion,
                    // a category, and extra metadata outside the current schema.
                    edited = true;
                    const value = store.value!;
                    value.summaries[0].text = "A edited";
                    value.summaries.splice(1, 1);
                    value.summaries[1].categoryId = "cat";
                    value.categories = [{ id: "cat", name: "Cat" }];
                    Object.assign(value, { modalSettings: { displayMode: "Recent" } });
                }
                return outcome;
            },
        });
        expect(execution.endReason).toBe("complete");
        expect(store.commits).toBe(3);
        expect(world.log.requests).toHaveLength(3);
        const [first, second, third] = store.checkpoints;
        expect(first.baseline).toEqual(prepared.snapshot);
        expect(second.baseline).toEqual(first.candidate);
        expect(third.baseline).toEqual(second.candidate);
        expect(execution.baseline).toEqual(third.candidate);
        // The baseline is the algorithm's own data, never the merged value: it still says "A".
        expect(execution.baseline!.summaries.map((summary) => summary.text)).toEqual([
            "A",
            "B",
            "C",
            ...plan.windows.map((_, i) => `Summary ${i + 1}: the events so far, in short.\n\nDetail ${i + 1}.`),
        ]);
        expect(store.value!.summaries.map((summary) => summary.text)).toEqual([
            "A edited",
            "C",
            ...execution.data.summaries.slice(3).map((summary) => summary.text),
        ]);
        expect(store.value!.summaries[1].categoryId).toBe("cat");
        expect(store.value!.categories).toEqual([{ id: "cat", name: "Cat" }]);
        expect(store.value).toHaveProperty("modalSettings", { displayMode: "Recent" });
        // Adopting the merged value as the baseline would hit the fast path and write the unedited text.
        const adopted = mergeHypaV3Write(store.value!, third.candidate, store.value!, false)!;
        expect(adopted.summaries[0].text).toBe("A");

        // The final selection write: recent selection of the three new summaries, mapped by identity.
        const selection = await selectHypaV3(host, prepared, execution);
        expect(selection.error).toBeUndefined();
        expect(selection.memory!.metrics!.lastRecentSummaries).toEqual([5, 4, 3]);
        const written = mergeHypaV3SelectionWrite(execution.baseline, selection.memory!, store.value, {
            selectionMade: true,
        })!;
        expect(written.summaries.map((summary) => summary.text)).toEqual(store.value!.summaries.map((s) => s.text));
        expect(written.summaries[0].text).toBe("A edited");
        expect(written.summaries[1].categoryId).toBe("cat");
        expect(written).toHaveProperty("modalSettings", { displayMode: "Recent" });
        expect(written.metrics!.lastRecentSummaries).toEqual([4, 3, 2]);
    });

    it("normalizes the candidate's metrics to the summaries left after the orphan cleanup, so the fast path keeps each metric on its summary", async () => {
        // Stored [A, O (orphan), B] with important [2] (B), recent [1] (O), similar [0] (A); 190 incoming:
        // 190 − 50 − 40 + 40 = 140, two windows.
        const scenario = flatScenario("v3-cleanup-append-metrics", 190, {
            room: {
                hypaV3Data: {
                    summaries: [stored(["m0", "m1"], "A"), stored(["gone-1"], "O"), stored(["m2", "m3"], "B")],
                    metrics: {
                        lastImportantSummaries: [2],
                        lastRecentSummaries: [1],
                        lastSimilarSummaries: [0],
                        lastRandomSummaries: [],
                    },
                },
            },
        });
        const { host, prepared, plan } = await setUp(scenario);
        expect(prepared.data.summaries.map((summary) => summary.text)).toEqual(["A", "B"]);
        expect(plan.windows).toHaveLength(2);
        const { store, checkpoint } = fakeStore(prepared.snapshot);
        const execution = await executeHypaV3Plan(host, prepared, plan, { checkpoint });
        expect(execution.endReason).toBe("complete");
        const [first] = store.checkpoints;
        expect(first.candidate.summaries.map((summary) => summary.text)).toEqual(["A", "B", expect.any(String)]);
        expect(first.candidate.metrics).toEqual({
            lastImportantSummaries: [1],
            lastRecentSummaries: [],
            lastSimilarSummaries: [0],
            lastRandomSummaries: [],
        });
        // Unchanged since the read: the candidate is written as it is, with the moved metrics.
        expect(first.merge(prepared.snapshot)).toBe(first.candidate);
        expect(store.value!.metrics).toEqual(first.candidate.metrics);
        // The prepared and execution state keep the metrics as read.
        expect(prepared.data.metrics!.lastImportantSummaries).toEqual([2]);
        expect(execution.data.metrics!.lastImportantSummaries).toEqual([2]);
    });

    it("skips a pending summary when stored memory is cleared to null", async () => {
        const reply = holds(1);
        const { host, prepared, plan } = await setUp(withStored("cleared-during-summary", 190), { hold: reply.hold });
        expect(plan.llmCalls).toBe(1);
        const { store, checkpoint } = fakeStore(prepared.snapshot);
        const pending = executeHypaV3Plan(host, prepared, plan, { checkpoint });

        await reply.allStarted;
        store.value = null;
        await reply.release(0);

        expect((await pending).endReason).toBe("writeSkipped");
        expect(store.value).toBeNull();
    });

    it("a refused checkpoint ends with writeSkipped: the window is not accepted and no later request is made", async () => {
        // 190 incoming, no summaries: 190 − 50 + 40 = 180, four windows.
        const { world, host, prepared, plan } = await setUp(flatScenario("v3-write-skipped", 190));
        expect(plan.windows).toHaveLength(4);
        const { store, checkpoint } = fakeStore(prepared.snapshot);
        const progress: [number, number][] = [];
        const execution = await executeHypaV3Plan(host, prepared, plan, {
            checkpoint: (write) => (store.commits === 1 ? "skipped" : checkpoint(write)),
            progress: (done, total) => progress.push([done, total]),
        });
        expect(execution.endReason).toBe("writeSkipped");
        if (execution.endReason !== "writeSkipped") throw new Error("unreachable");
        expect(execution.window).toBe(1);
        expect(execution.completed).toHaveLength(1);
        expect(execution.completed.map((executed) => executed.window)).toEqual([plan.windows[0]]);
        expect(execution.cursor).toBe(plan.windows[0].scanEnd);
        expect(execution.data.summaries).toHaveLength(1);
        expect(execution.baseline).toEqual(store.checkpoints[0].candidate);
        expect(store.commits).toBe(1);
        expect(world.log.requests).toHaveLength(2);
        expect(progress).toEqual([
            [0, 4],
            [1, 4],
        ]);
    });

    const stopCases = [
        { label: "standard", algorithm: "v3", preset: HOOKED_PRESET, sequential: false },
        { label: "experimental (sequential)", algorithm: "v3exp", preset: EXPERIMENTAL_HOOKED, sequential: true },
    ] as const;
    for (const { label, algorithm, preset, sequential } of stopCases) {
        it(`${label}: shouldStop after window 2 of 4 leaves two saved summaries and the cursor after window 2`, async () => {
            const scenario = flatScenario(`${algorithm}-stop-after-two`, 190, { algorithm, preset });
            const { world, host, prepared, plan } = await setUp(scenario);
            expect(plan.windows).toHaveLength(4);
            expect(plan.llmCalls).toBe(4);
            const { store, checkpoint } = fakeStore(prepared.snapshot);
            const execution = await executeHypaV3Plan(host, prepared, plan, {
                checkpoint,
                shouldStop: () => store.commits >= 2,
                sequential,
            });
            expect(execution.endReason).toBe("stopped");
            expect(execution.completed).toHaveLength(2);
            expect(execution.cursor).toBe(plan.windows[1].scanEnd);
            expect(execution.data.summaries).toHaveLength(2);
            expect(store.commits).toBe(2);
            expect(store.value!.summaries).toHaveLength(2);
            expect(world.log.requests).toHaveLength(2);
            if (prepared.implementation === "experimental") {
                expect(world.log.progress.at(-1)).toEqual({ open: false, miniMsg: "", msg: "", subMsg: "" });
            }
        });
    }
});

describe("execution with hooks: source validation", () => {
    /** The validator over the scenario's chats as the stored messages, which the test can change. */
    const validatorOf = (chats: OpenAIChat[]) => {
        const messages = messagesOf(chats);
        const sources = messageSources(messages);
        return { messages, beginValidation: () => createHypaV3SourceValidator(sources, currentOf(messages)) };
    };

    it("revalidates an accepted token-only window before a later checkpoint: a message edited after its acceptance ends with sourceInvalid and nothing saved", async () => {
        // One message per window, user messages left out of the summaries: window 1 (m0, a user message)
        // needs no request, window 2 (m1) does. 150 incoming: 150 − 50 + 40 = 140, four windows.
        const scenario = flatScenario("v3-token-only-then-edit", 150, {
            preset: { ...HOOKED_PRESET, maxChatsPerSummary: 1, doNotSummarizeUserMessage: true },
            chats: makeChats(8),
        });
        const { messages, beginValidation } = validatorOf(scenario.chats);
        const { world, host, prepared, plan } = await setUp(scenario, {
            // While window 2's summary request waits, the message of window 1 gets other text.
            hold: async () => {
                messages[0].data = "Message 0, rewritten after the window passed.";
            },
        });
        expect(plan.windows.map((window) => window.needsLlm)).toEqual([false, true, false, true]);
        const { store, checkpoint } = fakeStore(prepared.snapshot);
        const execution = await executeHypaV3Plan(host, prepared, plan, { checkpoint, beginValidation });
        expect(execution.endReason).toBe("sourceInvalid");
        if (execution.endReason !== "sourceInvalid") throw new Error("unreachable");
        expect(execution.window).toBe(0);
        expect(execution.completed).toHaveLength(0);
        expect(execution.completed).toEqual([]);
        expect(execution.cursor).toBe(prepared.startIdx);
        expect(execution.data.summaries).toEqual([]);
        expect(store.checkpoints).toHaveLength(0);
        expect(store.value).toEqual(prepared.snapshot);
        expect(world.log.requests).toHaveLength(1);
    });

    it("a committed window's trailing excluded entry changed before the next checkpoint ends with sourceInvalid: the stored summary stays, the execution rewinds", async () => {
        // Window 1 scans m0 and a blank m1 and summarizes m0 alone; m1 gets text while window 2 waits.
        const chats = makeChats(14);
        chats[1].content = "";
        const scenario = flatScenario("v3-trailing-blank-edited", 190, { chats });
        const { messages, beginValidation } = validatorOf(scenario.chats);
        const { world, host, prepared, plan } = await setUp(scenario, {
            hold: async (index) => {
                if (index === 1) {
                    messages[1].data = "Message 1, no longer blank.";
                }
            },
        });
        expect(plan.windows[0].includedMemos).toEqual(["m0"]);
        expect(plan.windows[0].scannedIds).toEqual(["m0", "m1"]);
        const { store, checkpoint } = fakeStore(prepared.snapshot);
        const execution = await executeHypaV3Plan(host, prepared, plan, { checkpoint, beginValidation });
        expect(execution.endReason).toBe("sourceInvalid");
        if (execution.endReason !== "sourceInvalid") throw new Error("unreachable");
        expect(execution.window).toBe(0);
        expect(store.commits).toBe(1);
        expect(store.value!.summaries.map((summary) => summary.chatMemos)).toEqual([["m0"]]);
        expect(execution.baseline).toEqual(store.checkpoints[0].candidate);
        expect(execution.completed).toHaveLength(0);
        expect(execution.cursor).toBe(0);
        expect(execution.data.summaries).toEqual([]);
        expect(world.log.requests).toHaveLength(2);
    });

    it("experimental: a later window answered first is never saved when an earlier window's message was deleted", async () => {
        // Three windows (170 incoming: 170 − 50 + 40 = 160), the last two requested together after the
        // first is saved; m3 is deleted while both wait, window 3 answers first.
        const scenario = flatScenario("v3exp-deleted-under-concurrency", 170, {
            algorithm: "v3exp",
            preset: { ...EXPERIMENTAL_HOOKED, summarizationMaxConcurrent: 2 },
        });
        const { messages, beginValidation } = validatorOf(scenario.chats);
        const { hold, allStarted, release } = holds(2, 1);
        const { world, host, prepared, plan } = await setUp(scenario, { hold });
        expect(plan.windows.map((window) => window.scannedIds)).toEqual([
            ["m0", "m1"],
            ["m2", "m3"],
            ["m4", "m5"],
        ]);
        const { store, checkpoint } = fakeStore(prepared.snapshot);
        const running = executeHypaV3Plan(host, prepared, plan, { checkpoint, beginValidation });
        await allStarted;
        messages.splice(3, 1);
        await release(2);
        await release(1);
        const execution = await running;
        expect(execution.endReason).toBe("sourceInvalid");
        if (execution.endReason !== "sourceInvalid") throw new Error("unreachable");
        expect(execution.window).toBe(1);
        expect(execution.completed).toHaveLength(1);
        expect(execution.data.summaries.map((summary) => [...summary.chatMemos])).toEqual([["m0", "m1"]]);
        expect(store.checkpoints).toHaveLength(1);
        expect(world.log.requests).toHaveLength(3);
        expect(world.log.progress.at(-1)).toEqual({ open: false, miniMsg: "", msg: "", subMsg: "" });
    });

    describe("the validator", () => {
        const greeting = "Hello there, traveler.";
        /** The greeting, then six messages; a window scanning `[start, end)` of them. */
        const history = () => {
            const chats: OpenAIChat[] = [{ role: "assistant", content: greeting }, ...makeChats(6)];
            const messages = messagesOf(chats.slice(1));
            const sources: HypaV3EntrySource[] = [
                { kind: "greeting", fmIndex: -1, textHash: hypaV3SourceHash(greeting) },
                ...messageSources(messages),
            ];
            const current: HypaV3CurrentSource = currentOf(messages, greeting);
            const windowOf = (scanStart: number, scanEnd: number, over = chats): HypaV3PlannedWindow => ({
                scanStart,
                scanEnd,
                scannedIds: over.slice(scanStart, scanEnd).map((chat) => chat.memo),
                included: [],
                includedMemos: [],
                removedTokens: 0,
                needsLlm: true,
            });
            return { chats, messages, sources, current, windowOf };
        };

        it("accepts an unchanged window with the greeting and rejects a changed greeting, index, or edited message", () => {
            const { messages, sources, current, windowOf } = history();
            const validate = createHypaV3SourceValidator(sources, current);
            expect(validate(windowOf(0, 3))).toBe(true);
            expect(validate(windowOf(3, 5))).toBe(true);
            expect(createHypaV3SourceValidator(sources, { ...current, greeting: "Hi." })(windowOf(0, 3))).toBe(false);
            expect(createHypaV3SourceValidator(sources, { ...current, fmIndex: 0 })(windowOf(0, 3))).toBe(false);
            // A window after the greeting does not read it; one anchored on the greeting needs it.
            expect(createHypaV3SourceValidator(sources, { ...current, fmIndex: 0 })(windowOf(3, 5))).toBe(true);
            const noGreeting = createHypaV3SourceValidator(sources, { ...current, greeting: undefined });
            expect(noGreeting(windowOf(3, 5))).toBe(true);
            expect(noGreeting(windowOf(1, 3))).toBe(false);
            // An edit inside the window fails, outside it does not; a blank message's edit counts too.
            const edited = messages.map((message) => ({ ...message }));
            edited[3].data = "Message 2, rewritten.";
            const validateEdited = createHypaV3SourceValidator(sources, currentOf(edited, greeting));
            expect(validateEdited(windowOf(3, 5))).toBe(false);
            expect(validateEdited(windowOf(0, 3))).toBe(true);
            // The chat is gone.
            expect(createHypaV3SourceValidator(sources, null)(windowOf(0, 3))).toBe(false);
        });

        it("rejects a message inserted, deleted, re-enabled, or duplicated in or right before the window, not one before its anchor", () => {
            const { messages, sources, current, windowOf } = history();
            // Inserted between m2 and m3: inside the window scanning them, right before the window
            // starting at m3, and of no concern to the windows before it.
            const inserted = [...messages.slice(0, 3), { chatId: "x", data: "inserted" }, ...messages.slice(3)];
            const withInsertion = createHypaV3SourceValidator(sources, currentOf(inserted, greeting));
            expect(withInsertion(windowOf(3, 5))).toBe(false);
            expect(withInsertion(windowOf(4, 6))).toBe(false);
            expect(withInsertion(windowOf(0, 3))).toBe(true);
            expect(withInsertion(windowOf(5, 7))).toBe(true);
            const deleted = messages.filter((message) => message.chatId !== "m3");
            expect(createHypaV3SourceValidator(sources, currentOf(deleted, greeting))(windowOf(3, 5))).toBe(false);
            // A message disabled at the capture was not an entry; enabling it inserts one.
            const disabled = [
                ...messages.slice(0, 3),
                { chatId: "d", data: "hidden", disabled: true },
                ...messages.slice(3),
            ];
            expect(createHypaV3SourceValidator(sources, currentOf(disabled, greeting))(windowOf(3, 5))).toBe(true);
            disabled[3].disabled = false;
            expect(createHypaV3SourceValidator(sources, currentOf(disabled, greeting))(windowOf(3, 5))).toBe(false);
            const duplicated = [...messages, { ...messages[2] }];
            expect(createHypaV3SourceValidator(sources, currentOf(duplicated, greeting))(windowOf(3, 5))).toBe(false);
            // A deletion before the anchor leaves the window's interval as it was.
            const earlier = messages.filter((message) => message.chatId !== "m0");
            expect(createHypaV3SourceValidator(sources, currentOf(earlier, greeting))(windowOf(3, 5))).toBe(true);
            expect(current.messages).toHaveLength(6);
        });

        it("follows a history reset: the entries after the last `allBefore` start the history, without the greeting", () => {
            const { messages, windowOf } = history();
            const reset: StoredMessage[] = [
                ...messages.slice(0, 2),
                { chatId: "r", data: "reset", disabled: "allBefore" },
                ...messages.slice(2),
            ];
            // Captured after the reset: the history is m2..m5, no greeting.
            const chats = makeChats(6).slice(2);
            const sources = messageSources(messagesOf(chats));
            const validate = createHypaV3SourceValidator(sources, currentOf(reset, greeting));
            expect(validate(windowOf(0, 2, chats))).toBe(true);
            // The reset undone: the greeting and two messages come before the window's first entry.
            reset[2].disabled = undefined;
            const afterReset = createHypaV3SourceValidator(sources, currentOf(reset, greeting));
            expect(afterReset(windowOf(0, 2, chats))).toBe(false);
        });

        it("rejects sources misaligned with the window, a message without an id, and keeps example entries by their memo", () => {
            const { sources, current, windowOf } = history();
            const validate = createHypaV3SourceValidator(sources, current);
            expect(validate({ ...windowOf(0, 3), scannedIds: [undefined, "m0"] })).toBe(false);
            expect(validate({ ...windowOf(0, 3), scannedIds: ["m0", "m0", "m1"] })).toBe(false);
            expect(validate(windowOf(5, 8))).toBe(false);
            expect(createHypaV3SourceValidator(sources.slice(0, 2), current)(windowOf(0, 3))).toBe(false);
            // An example and the new-chat marker before the history: entries without a stored message.
            const prelude: OpenAIChat[] = [
                { role: "user", name: "example_user", content: "An example." },
                { role: "system", content: "[Start a new chat]", memo: "NewChat" },
            ];
            const chats = [...prelude, ...makeChats(4)];
            const messages = messagesOf(chats.slice(2));
            const preludeSources: HypaV3EntrySource[] = [
                { kind: "other", memo: undefined },
                { kind: "other", memo: "NewChat" },
                ...messageSources(messages),
            ];
            const withPrelude = createHypaV3SourceValidator(preludeSources, currentOf(messages));
            expect(withPrelude(windowOf(0, 4, chats))).toBe(true);
            expect(withPrelude({ ...windowOf(0, 4, chats), scannedIds: [undefined, undefined, "m0", "m1"] })).toBe(
                false,
            );
            const noId = createHypaV3SourceValidator(
                [...preludeSources.slice(0, 2), { kind: "message", id: undefined, textHash: hypaV3SourceHash("x") }],
                currentOf([{ chatId: undefined, data: "x" }]),
            );
            expect(noId({ ...windowOf(0, 3, chats), scannedIds: [undefined, "NewChat", undefined] })).toBe(false);
        });

        it("hashes the stored text by its UTF-16 code units, so lone surrogates differ", () => {
            expect(hypaV3SourceHash("\ud800")).not.toBe(hypaV3SourceHash("\ud801"));
            expect(hypaV3SourceHash("same")).toBe(hypaV3SourceHash("same"));
        });
    });
});

describe("execution with hooks: experimental concurrency, aborts, and hook exceptions", () => {
    it("experimental: the first summary is requested alone, the others together once it is saved, and none after its failure", async () => {
        // Three windows (170 incoming: 170 − 50 + 40 = 160).
        for (const failed of [false, true]) {
            const scenario = flatScenario("v3exp-first-alone", 170, {
                algorithm: "v3exp",
                preset: { ...EXPERIMENTAL_HOOKED, summarizationMaxConcurrent: 3 },
                ...(failed ? { summaries: [{ fail: "the summary model is down" }] } : {}),
            });
            const { hold, allStarted: firstStarted, release } = holds(1);
            const { world, host, prepared, plan } = await setUp(scenario, { hold });
            expect(plan.llmCalls).toBe(3);
            const { store, checkpoint } = fakeStore(prepared.snapshot);
            const running = executeHypaV3Plan(host, prepared, plan, { checkpoint });
            await firstStarted;
            expect(world.log.requests).toHaveLength(1);
            await release(0);
            expect(store.commits).toBe(failed ? 0 : 1);
            if (!failed) {
                expect(world.log.requests).toHaveLength(3);
                await release(1);
                await release(2);
            }
            expect((await running).endReason).toBe(failed ? "providerFailed" : "complete");
            expect(world.log.requests).toHaveLength(failed ? 1 : 3);
        }
    });

    it("experimental: out-of-order answers save only the consecutive prefix before a failure", async () => {
        // Three windows (170 incoming: 170 − 50 + 40 = 160), the last two requested together after the
        // first is saved; the third answers before the failing second.
        const scenario = flatScenario("v3exp-prefix-under-failure", 170, {
            algorithm: "v3exp",
            preset: { ...EXPERIMENTAL_HOOKED, summarizationMaxConcurrent: 3 },
            summaries: ["Batch summary one.", { fail: "the summary model is down" }, "Batch summary three."],
        });
        const { hold, allStarted, release } = holds(2, 1);
        const { world, host, prepared, plan } = await setUp(scenario, { hold });
        expect(plan.llmCalls).toBe(3);
        const answers: string[] = [];
        const request = host.request;
        host.request = async (...args) => {
            const answer = await request(...args);
            if (answer.type === "success") answers.push(answer.result);
            return answer;
        };
        const { store, checkpoint } = fakeStore(prepared.snapshot);
        const running = executeHypaV3Plan(host, prepared, plan, { checkpoint });
        await allStarted;
        expect.soft(store.commits).toBe(1);
        await release(2);
        expect.soft(store.commits).toBe(1);
        await release(1);
        const execution = await running;
        expect(answers).toEqual(["Batch summary one.", "Batch summary three."]);
        expect(execution).toMatchObject({
            endReason: "providerFailed",
            failedWindow: 1,
            error: "[HypaV3] Summarization failed: Error: the summary model is down",
            completed: [{ window: plan.windows[0], summary: { text: "Batch summary one." } }],
            cursor: plan.windows[0].scanEnd,
        });
        expect(execution.data.summaries.map((summary) => summary.text)).toEqual(["Batch summary one."]);
        expect(store.value!.summaries.map((summary) => summary.text)).toEqual(["Batch summary one."]);
        expect(store.checkpoints).toHaveLength(1);
        expect(world.log.requests).toHaveLength(3);
        expect(world.log.progress.at(-1)).toEqual({ open: false, miniMsg: "", msg: "", subMsg: "" });
    });

    it("experimental: a plan without summary requests runs without the rate limiter and emits no queue notice", async () => {
        // Only user messages, left out of the summaries: one window that moves the cursor. The limiter
        // settings would be refused if one were constructed.
        const scenario = flatScenario("v3exp-token-only-plan", 160, {
            algorithm: "v3exp",
            preset: {
                ...EXPERIMENTAL_HOOKED,
                doNotSummarizeUserMessage: true,
                summarizationRequestsPerMinute: 1,
                summarizationMaxConcurrent: 2,
            },
            chats: makeChats(8).map((chat) => ({ ...chat, role: "user" as const })),
        });
        const { world, host, prepared, plan } = await setUp(scenario);
        expect(plan.windows.map((window) => window.needsLlm)).toEqual([false]);
        const progress: [number, number][] = [];
        const execution = await executeHypaV3Plan(host, prepared, plan, {
            checkpoint: () => "committed",
            progress: (done, total) => progress.push([done, total]),
        });
        expect(execution.endReason).toBe("complete");
        expect(execution.completed).toHaveLength(1);
        expect(execution.cursor).toBe(plan.windows[0].scanEnd);
        expect(world.log.progress).toEqual([]);
        expect(world.log.requests).toEqual([]);
        expect(progress).toEqual([]);
    });

    it("standard: throws the abort reason when a pending provider request rejects after cancellation", async () => {
        let start!: () => void;
        const started = new Promise<void>((resolve) => {
            start = resolve;
        });
        let rejectReply!: (error: Error) => void;
        const reply = new Promise<never>((_, reject) => {
            rejectReply = reject;
        });
        const { host, controller, prepared, plan } = await setUp(flatScenario("abort-during-summary", 150), {
            hold: () => {
                start();
                return reply;
            },
        });
        expect(plan.llmCalls).toBeGreaterThan(0);
        host.fence = () => controller.signal.throwIfAborted();
        const { store, checkpoint } = fakeStore(prepared.snapshot);
        const pending = executeHypaV3Plan(host, prepared, plan, { checkpoint });

        await started;
        const reason = new Error("Summary cancelled");
        controller.abort(reason);
        rejectReply(new Error("Provider unavailable"));

        await expect(pending).rejects.toBe(reason);
        expect(store.checkpoints).toHaveLength(0);
    });

    it("standard: fails a reply containing only thoughts without advancing or saving", async () => {
        const scenario = flatScenario("thoughts-only-summary", 150, { summaries: ["<Thoughts>reasoning</Thoughts>"] });
        const { host, prepared, plan } = await setUp(scenario);
        const { store, checkpoint } = fakeStore(prepared.snapshot);

        const execution = await executeHypaV3Plan(host, prepared, plan, { checkpoint });

        expect(execution).toMatchObject({
            endReason: "providerFailed",
            cursor: prepared.startIdx,
            error: expect.stringContaining("Empty summary after removing thoughts content"),
        });
        expect(store.checkpoints).toHaveLength(0);
    });

    it.each([
        { mode: "standard", algorithm: "v3", preset: HOOKED_PRESET },
        { mode: "experimental", algorithm: "v3exp", preset: EXPERIMENTAL_HOOKED },
    ] as const)("$mode: refuses a summary cut off at a token limit and names the setting", async (row) => {
        // The Responses API and an answer without room for text fail by themselves, with a text of their own.
        for (const type of ["success", "fail"] as const) {
            const { host, prepared, plan } = await setUp(flatScenario("cut-summary", 170, row));
            expect(plan.llmCalls).toBeGreaterThan(0);
            host.request = async () => ({ type, result: "Half a sen", endReason: "length" });
            const { store, checkpoint } = fakeStore(prepared.snapshot);

            const execution = await executeHypaV3Plan(host, prepared, plan, { checkpoint });

            expect(execution, type).toMatchObject({
                endReason: "providerFailed",
                failedWindow: 0,
                cursor: prepared.startIdx,
                error: expect.stringContaining('Raise "Max Response Size" in the prompt preset.'),
            });
            expect(store.checkpoints).toHaveLength(0);
        }
    });

    it("standard: an abort raised from a hook is thrown, never returned as complete, and the saved summaries stay", async () => {
        // One message per window, user messages left out: window 1 (an assistant message) is summarized,
        // window 2 (a user message) only moves the cursor; the progress hook aborts after the first save.
        const chats = makeChats(8).map((chat, i) => ({
            ...chat,
            role: i % 2 === 0 ? ("assistant" as const) : ("user" as const),
        }));
        const scenario = flatScenario("v3-abort-from-progress", 150, {
            preset: { ...HOOKED_PRESET, maxChatsPerSummary: 1, doNotSummarizeUserMessage: true },
            chats,
        });
        const { world, host, controller, prepared, plan } = await setUp(scenario);
        expect(plan.windows.map((window) => window.needsLlm)).toEqual([true, false, true, false]);
        const { store, checkpoint } = fakeStore(prepared.snapshot);
        await expect(
            executeHypaV3Plan(host, prepared, plan, {
                checkpoint,
                progress: (done) => {
                    if (done === 1) {
                        controller.abort();
                    }
                },
            }),
        ).rejects.toThrow("aborted by the job");
        expect(store.commits).toBe(1);
        expect(world.log.requests).toHaveLength(1);

        // An already-aborted execution makes no request.
        const again = await setUp(scenario);
        again.controller.abort();
        await expect(executeHypaV3Plan(again.host, again.prepared, again.plan, { checkpoint })).rejects.toThrow(
            "aborted by the job",
        );
        expect(again.world.log.requests).toHaveLength(0);

        // An abort from the last window's save, with no window left to start: thrown all the same.
        const lastIsSummary = await setUp({
            ...scenario,
            name: "v3-abort-from-last-progress",
            chats: chats.map((chat, i) => ({
                ...chat,
                role: i % 2 === 0 ? ("user" as const) : ("assistant" as const),
            })),
        });
        expect(lastIsSummary.plan.windows.map((window) => window.needsLlm)).toEqual([false, true, false, true]);
        const last = fakeStore(lastIsSummary.prepared.snapshot);
        await expect(
            executeHypaV3Plan(lastIsSummary.host, lastIsSummary.prepared, lastIsSummary.plan, {
                checkpoint: last.checkpoint,
                progress: (done) => {
                    if (done === 2) {
                        lastIsSummary.controller.abort();
                    }
                },
            }),
        ).rejects.toThrow("aborted by the job");
        expect(last.store.commits).toBe(2);
        expect(lastIsSummary.world.log.requests).toHaveLength(2);
    });

    it("experimental: a shouldStop hook that throws inside a queued request propagates its own exception and leaves the notice closed", async () => {
        // Two windows (160 incoming). The hook is read at the start, then for each window before its
        // request is submitted and when it starts: the fifth reading (the start of window 2's) throws.
        const scenario = flatScenario("v3exp-stop-hook-throws", 160, {
            algorithm: "v3exp",
            preset: { ...EXPERIMENTAL_TWO_WINDOWS, summarizationMaxConcurrent: 2 },
        });
        const { world, host, prepared, plan } = await setUp(scenario);
        expect(plan.llmCalls).toBe(2);
        const { store, checkpoint } = fakeStore(prepared.snapshot);
        let readings = 0;
        await expect(
            executeHypaV3Plan(host, prepared, plan, {
                checkpoint,
                shouldStop: () => {
                    readings++;
                    if (readings === 5) {
                        throw new Error("stop hook broke");
                    }
                    return false;
                },
            }),
        ).rejects.toThrow("stop hook broke");
        expect(store.commits).toBe(1);
        expect(world.log.requests).toHaveLength(1);
        expect(world.log.progress.at(-1)).toEqual({ open: false, miniMsg: "", msg: "", subMsg: "" });
    });
});
