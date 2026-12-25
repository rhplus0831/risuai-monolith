// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { translationSourceHash } from "../../../shared/translation/hash.ts";
import { messages as llmMessages } from "../llm/messages.ts";
import { MAX_RUNNING_TRANSLATIONS, TRANSLATION_DEADLINE_MS } from "../translation/runner.ts";
import { CHAT, createTranslationRunnerHarness, m, silenceTranslationLogs, tr } from "./translateHarness.ts";

silenceTranslationLogs();

describe("createTranslationRunner over a fake request layer", () => {
    const {
        build,
        calls,
        chatBatch,
        deleteChat,
        enableAutoTranslation,
        fake,
        message,
        patch,
        pendingAnswers,
        req,
        target,
        tick,
        until,
    } = createTranslationRunnerHarness();

    it("requires force to replace a stale hand-edited translation", async () => {
        const { runner } = build();
        const edited = tr("Hand edited", "text 0", { edited: true });
        chatBatch([
            { op: "setTranslation", id: "m0", translation: edited },
            { op: "setText", id: "m0", text: "Continued source" },
        ]);
        expect(await runner.translate(req("m0"))).toEqual({
            ok: false,
            status: 409,
            error: "staleEditedTranslation",
            edit: translationSourceHash("Hand edited"),
        });
        expect(calls).toHaveLength(0);
        expect(message("m0").translation).toEqual(edited);
        fake.answer = async () => ({ type: "success", result: "Replacement" });
        expect(await runner.translate(req("m0", { force: true }))).toMatchObject({
            ok: true,
            outcome: "applied",
            translation: { text: "Replacement" },
        });
        expect(calls).toHaveLength(1);
    });

    it("keeps a hand edit other than the translation a forced request replaces, and names it for the tab's question", async () => {
        const { runner } = build();
        const edited = tr("Corrected on the phone", "text 0", { edited: true });
        chatBatch([{ op: "setTranslation", id: "m0", translation: edited }]);
        const edit = translationSourceHash(edited.text);
        for (const replaces of [translationSourceHash("The translation the tab shows"), null]) {
            expect(await runner.translate(req("m0", { force: true, replaces }))).toEqual({
                ok: false,
                status: 409,
                error: "editedTranslation",
                edit,
            });
        }
        expect(calls).toHaveLength(0);
        expect(message("m0").translation).toEqual(edited);

        // The edit the user agreed to replace goes, and a machine translation needs no agreement.
        for (const replaces of [edit, null]) {
            expect(await runner.translate(req("m0", { force: true, replaces }))).toMatchObject({
                ok: true,
                outcome: "applied",
            });
        }
        expect(calls).toHaveLength(2);
    });

    it("answers fresh without a run or a map entry, runs again with force, and lets a non-forced request join that run", async () => {
        const { runner, lock } = build();
        enableAutoTranslation();
        chatBatch([{ op: "setTranslation", id: "m0", translation: tr("old", "text 0") }]);
        expect(await runner.translate(req("m0"))).toEqual({
            ok: true,
            outcome: "fresh",
            translation: tr("old", "text 0"),
        });
        expect(calls).toHaveLength(0);
        expect(runner.runningCount()).toBe(0);

        const pending = pendingAnswers();
        const forced = runner.translate(req("m0", { force: true }));
        expect(runner.handOff(target(), ["m0"])).toEqual(["m0"]);
        expect(runner.runningCount()).toBe(1);
        const joined = runner.translate(req("m0"));
        await until(() => pending.length === 1);
        expect(calls).toHaveLength(1);
        pending[0].resolve({ type: "success", result: "new" });
        const results = await Promise.all([forced, joined]);
        expect(results[0]).toMatchObject({ ok: true, outcome: "applied", translation: { text: "new" } });
        expect(results[1]).toEqual(results[0]);
        expect(message("m0").translation?.text).toBe("new");

        // A message a generation owns is refused before any request.
        lock.addToken("t");
        lock.acquire({ characterId: "c", chatId: "k", messageId: "m1" }, { jobId: "j", generationId: "g", token: "t" });
        expect(await runner.translate(req("m1"))).toEqual({ ok: false, status: 409, error: "generating" });
        expect(calls).toHaveLength(1);
    });

    it("fails a reasoning-only forced translation and keeps the saved translation fresh", async () => {
        const { runner } = build();
        const previous = tr("A carefully corrected translation", "text 0", { edited: true });
        chatBatch([{ op: "setTranslation", id: "m0", translation: previous }]);
        fake.answer = async () => ({ type: "success", result: "<think>Consider the phrasing.</think>" });

        expect(await runner.translate(req("m0", { force: true }))).toEqual({
            ok: false,
            status: 502,
            error: "The translation model answered in an unexpected form",
        });
        expect(message("m0").translation).toEqual(previous);
        expect(await runner.translate(req("m0"))).toEqual({ ok: true, outcome: "fresh", translation: previous });
        expect(calls).toHaveLength(1);
    });

    it("ends at the deadline from the timer: callers settle 504, the request keeps counting until it stops, and its late answer is never written", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        const { runner } = build();
        const pending = pendingAnswers();
        const result = runner.translate(req("m0"));
        await until(() => pending.length === 1);
        expect(runner.runningCount()).toBe(1);
        vi.advanceTimersByTime(TRANSLATION_DEADLINE_MS - 1);
        await tick();
        expect(runner.runningCount()).toBe(1);
        vi.advanceTimersByTime(1);
        expect(await result).toEqual({ ok: false, status: 504, error: "The translation took too long" });
        expect(calls[0].signal.aborted).toBe(true);
        expect(runner.runningCount()).toBe(0);
        expect(runner.workingCount()).toBe(1);
        pending[0].resolve({ type: "success", result: "late" });
        await until(() => runner.workingCount() === 0);
        expect(message("m0").translation).toBeUndefined();
    });

    it("ends at the deadline read from the clock when the timer has not fired: a response past it is 504 and not written", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        const { runner } = build();
        const pending = pendingAnswers();
        const result = runner.translate(req("m0"));
        await until(() => pending.length === 1);
        vi.setSystemTime(Date.now() + TRANSLATION_DEADLINE_MS);
        pending[0].resolve({ type: "success", result: "late" });
        expect(await result).toEqual({ ok: false, status: 504, error: "The translation took too long" });
        await until(() => runner.workingCount() === 0);
        expect(message("m0").translation).toBeUndefined();
    });

    it("an immediate retry loop (a banned character set) yields each attempt and still ends at the deadline", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        const { runner } = build();
        // A budget the deadline comes before: a rejection counts against `requestRetrys`.
        patch("providers", { banCharacterset: ["Latin"], requestRetrys: 1_000 });
        fake.answer = async () => ({ type: "success", result: "latin again" });
        const start = Date.now();
        const result = runner.translate(req("m0"));
        // The loop retries at once; this test's own turns still run between the attempts.
        await until(() => calls.length >= 5);
        expect(runner.runningCount()).toBe(1);
        vi.setSystemTime(start + TRANSLATION_DEADLINE_MS);
        expect(await result).toEqual({ ok: false, status: 504, error: "The translation took too long" });
        await until(() => runner.workingCount() === 0);
        const attempts = calls.length;
        await tick();
        await tick();
        expect(calls.length).toBe(attempts);
        expect(message("m0").translation).toBeUndefined();
    });

    it("counts capacity on unsettled work: 429 past 16, also for a fresh stored translation, and still after pause ended the runs", async () => {
        const { runner } = build();
        chatBatch([{ op: "setTranslation", id: "m17", translation: tr("old", "text 17") }]);
        const pending = pendingAnswers();
        const results = Array.from({ length: MAX_RUNNING_TRANSLATIONS }, (_, i) => runner.translate(req(`m${i}`)));
        await until(() => pending.length === MAX_RUNNING_TRANSLATIONS);
        const refused = { ok: false, status: 429, error: "Too many translations are running" };
        expect(await runner.translate(req("m16"))).toEqual(refused);
        expect(await runner.translate(req("m17"))).toEqual(refused);
        // A joiner is not new work.
        const joined = runner.translate(req("m0", { force: true }));

        runner.pause("The server data is being replaced");
        for (const result of await Promise.all(results)) {
            expect(result).toEqual({ ok: false, status: 503, error: "The server data is being replaced" });
        }
        expect(await joined).toEqual({ ok: false, status: 503, error: "The server data is being replaced" });
        expect(runner.runningCount()).toBe(0);
        expect(runner.workingCount()).toBe(MAX_RUNNING_TRANSLATIONS);
        expect(await runner.translate(req("m16"))).toEqual({
            ok: false,
            status: 503,
            error: "The server data is being replaced",
        });
        runner.resume();
        expect(await runner.translate(req("m16"))).toEqual(refused);

        for (const entry of pending) {
            entry.resolve({ type: "success", result: "late" });
        }
        await until(() => runner.workingCount() === 0);
        expect(message("m0").translation).toBeUndefined();
        fake.answer = async () => ({ type: "success", result: "번역" });
        expect(await runner.translate(req("m16"))).toMatchObject({ ok: true, outcome: "applied" });
        expect(calls).toHaveLength(MAX_RUNNING_TRANSLATIONS + 1);
    });

    it("counts a superseded provider against all 16 slots until it drains", async () => {
        const { runner } = build();
        const pending = pendingAnswers();
        const runs = Array.from({ length: 16 }, (_, i) => runner.translate(req(`m${i}`)));
        await until(() => pending.length === 16);
        chatBatch([{ op: "setText", id: "m0", text: "edited at capacity" }]);

        const replacement = runner.translate(req("m0"));
        expect(calls[0].signal.aborted).toBe(true);
        expect(await runs[0]).toEqual({ ok: true, outcome: "ignored", translation: null });
        expect(await replacement).toEqual({ ok: false, status: 429, error: "Too many translations are running" });
        expect(runner.runningCount()).toBe(15);
        expect(runner.workingCount()).toBe(16);
        expect(calls).toHaveLength(16);

        pending[0].resolve({ type: "success", result: "stale" });
        await until(() => runner.workingCount() === 15);
        expect(message("m0").translation).toBeUndefined();
        fake.answer = async () => ({ type: "success", result: "current" });
        expect(await runner.translate(req("m0"))).toMatchObject({
            ok: true,
            outcome: "applied",
            translation: { text: "current" },
        });
        expect(calls).toHaveLength(17);
        for (const answer of pending.slice(1)) answer.resolve({ type: "success", result: "finished" });
        await Promise.all(runs);
        await until(() => runner.workingCount() === 0);
    });

    it("the write fence: shutdown settles the run 503, its answer is never written, and resume does not reopen", async () => {
        const { runner } = build();
        const pending = pendingAnswers();
        const result = runner.translate(req("m0"));
        await until(() => pending.length === 1);
        runner.beginShutdown();
        expect(await result).toEqual({ ok: false, status: 503, error: "The server is shutting down" });
        expect(calls[0].signal.aborted).toBe(true);
        runner.resume();
        expect(await runner.translate(req("m1"))).toEqual({
            ok: false,
            status: 503,
            error: "The server is shutting down",
        });
        pending[0].resolve({ type: "success", result: "late" });
        const drained = runner.drain();
        await until(() => runner.workingCount() === 0);
        await drained;
        expect(message("m0").translation).toBeUndefined();
    });

    it("the write fence: a maintenance gate closed at the write is 503 and nothing is written", async () => {
        const { runner } = build();
        const pending = pendingAnswers();
        const result = runner.translate(req("m0"));
        await until(() => pending.length === 1);
        fake.gateClosed = true;
        pending[0].resolve({ type: "success", result: "new" });
        expect(await result).toEqual({ ok: false, status: 503, error: "The server data is being replaced" });
        expect(message("m0").translation).toBeUndefined();
        fake.gateClosed = false;
        fake.answer = async () => ({ type: "success", result: "번역" });
        expect(await runner.translate(req("m0"))).toMatchObject({ ok: true, outcome: "applied" });
    });

    it("a message or chat gone before the write is 404; a chat recreated under the same id is 409", async () => {
        const { runner } = build();
        const pending = pendingAnswers();
        const gone = runner.translate(req("m0"));
        await until(() => pending.length === 1);
        chatBatch([{ op: "remove", ids: ["m0"] }]);
        pending[0].resolve({ type: "success", result: "new" });
        expect(await gone).toEqual({ ok: false, status: 404, error: "The message no longer exists" });

        const chatGone = runner.translate(req("m1"));
        await until(() => pending.length === 2);
        deleteChat();
        pending[1].resolve({ type: "success", result: "new" });
        expect(await chatGone).toEqual({ ok: false, status: 404, error: "The chat no longer exists" });

        chatBatch([{ op: "create", chat: CHAT as never }], null);
        const replaced = runner.translate(req("m1"));
        await until(() => pending.length === 3);
        deleteChat();
        chatBatch([{ op: "create", chat: CHAT as never }], null);
        pending[2].resolve({ type: "success", result: "new" });
        expect(await replaced).toEqual({
            ok: false,
            status: 409,
            error: "The chat changed while it was translated; translate again",
        });
        expect(message("m1").translation).toBeUndefined();
        expect(runner.runningCount()).toBe(0);
    });

    it("maps a streaming answer (cancelled), a failed answer, and an unexpected failure", async () => {
        const { runner } = build();
        let cancelled = false;
        fake.answer = async () => ({
            type: "streaming",
            result: new ReadableStream({
                cancel() {
                    cancelled = true;
                },
            }),
        });
        expect(await runner.translate(req("m0"))).toEqual({
            ok: false,
            status: 502,
            error: "The translation model answered in an unexpected form",
        });
        expect(cancelled).toBe(true);

        fake.answer = async () => ({ type: "fail", result: "upstream said no", noRetry: true });
        expect(await runner.translate(req("m0"))).toEqual({ ok: false, status: 502, error: "upstream said no" });

        const logged = vi.spyOn(console, "error").mockImplementation(() => {});
        fake.answer = async () => {
            throw new Error("kaboom with details");
        };
        expect(await runner.translate(req("m0"))).toEqual({ ok: false, status: 500, error: "The translation failed" });
        expect(logged).toHaveBeenCalledWith("[translate] unexpected failure:", "Error");
        expect(logged.mock.calls.flat().join(" ")).not.toContain("kaboom");
        logged.mockRestore();
        expect(message("m0").translation).toBeUndefined();
        expect(runner.workingCount()).toBe(0);
    });

    it("hands off stale messages with isolated scopes and skips fresh translations until text changes", async () => {
        const { runner } = build();
        enableAutoTranslation();
        chatBatch([{ op: "setTranslation", id: "m0", translation: tr("typed", "text 0") }]);
        const ids = ["r1", "r2", "m0"];
        expect(runner.handOff(target(), ids)).toEqual(["r1", "r2"]);
        await runner.drain();
        expect(calls.map((spec) => spec.messageId)).toEqual(["r1", "r2"]);
        expect(calls[0].loaded.db).not.toBe(calls[1].loaded.db);
        expect(message("m0").translation?.text).toBe("typed");

        expect(runner.handOff(target(), ids)).toEqual([]);
        chatBatch([{ op: "setText", id: "r1", text: "new version" }]);
        expect(runner.handOff(target(), ids)).toEqual(["r1"]);
        await runner.drain();
        expect(message("r1").translation?.sourceHash).toBe(translationSourceHash("new version"));
    });

    it("handOff starts an unforced run per message when the chat auto-translates on the stored LLM translation, skips user messages with translateBotOnly, and returns only the ids with a run", async () => {
        const { runner, lock } = build();
        const pending = pendingAnswers();
        const sent = () => pending.length;

        // Off: the chat's flag, a target language, the LLM translator, and the stored target are all needed.
        patch("memoryTranslateMedia", { translatorType: "llm", llmTranslationTarget: "message" });
        expect(runner.handOff(target(), ["m0"])).toEqual([]);
        chatBatch([{ op: "meta", set: { autoTranslate: true }, unset: [] }]);
        patch("memoryTranslateMedia", { translator: "" });
        expect(runner.handOff(target(), ["m0"])).toEqual([]);
        patch("memoryTranslateMedia", { translator: "ko", translatorType: "google" });
        expect(runner.handOff(target(), ["m0"])).toEqual([]);
        patch("memoryTranslateMedia", { translatorType: "llm", llmTranslationTarget: "rendered" });
        expect(runner.handOff(target(), ["m0"])).toEqual([]);
        patch("memoryTranslateMedia", { llmTranslationTarget: "message" });
        expect(runner.handOff({ ...target(), chatId: "nope" }, ["m0"])).toEqual([]);
        expect(runner.handOff(target(), [])).toEqual([]);
        await tick();
        expect(runner.runningCount()).toBe(0);
        expect(sent()).toBe(0);

        // On: one run per message (duplicates once, unknown ids skipped), each an unforced start.
        chatBatch([
            {
                op: "append",
                messages: [m("r1", "reply one", "char"), m("r2", "reply two", "char")],
                anchor: { end: true },
            },
        ]);
        expect(runner.handOff(target(), ["r1", "m0", "r1", "nope"])).toEqual(["r1", "m0"]);
        expect(runner.runningCount()).toBe(2);
        await until(() => sent() === 2);
        const source = (index: number) => JSON.stringify(calls[index].arg.formated);
        expect(source(0)).toContain("reply one");
        expect(source(1)).toContain("text 0");
        // A message in flight is reported again (the tab follows it); a fresh one and a locked one are not.
        expect(runner.handOff(target(), ["r1"])).toEqual(["r1"]);
        expect(runner.runningCount()).toBe(2);
        pending[0].resolve({ type: "success", result: "하나" });
        pending[1].resolve({ type: "success", result: "영" });
        await until(() => runner.runningCount() === 0);
        expect(message("r1").translation).toMatchObject({
            text: "하나",
            sourceHash: translationSourceHash("reply one"),
        });
        expect(message("m0").translation).toMatchObject({ text: "영" });
        expect(runner.handOff(target(), ["r1", "m0"])).toEqual([]);
        lock.addToken("t");
        lock.acquire({ characterId: "c", chatId: "k", messageId: "r2" }, { jobId: "j", generationId: "g", token: "t" });
        expect(runner.handOff(target(), ["r2"])).toEqual([]);
        lock.release({ characterId: "c", chatId: "k", messageId: "r2" }, "t", "g");
        expect(runner.runningCount()).toBe(0);
        expect(sent()).toBe(2);

        // Bot replies only: the user messages are skipped, the replies translated.
        chatBatch([{ op: "meta", set: { translateBotOnly: true }, unset: [] }]);
        expect(runner.handOff(target(), ["r2", "m1"])).toEqual(["r2"]);
        expect(runner.runningCount()).toBe(1);
        await until(() => sent() === 3);
        expect(source(2)).toContain("reply two");
        expect(calls[2].arg).toMatchObject({ useStreaming: false, noMultiGen: true });

        // Ids that fail the chat's display binding or name a missing record hand nothing over, also while
        // the message's run is in flight (a joiner's refusal is not "in flight").
        expect(runner.handOff({ ...target(), modelPresetId: "other" }, ["r2", "m1"])).toEqual([]);
        expect(runner.handOff({ ...target(), personaId: "nope" }, ["r2"])).toEqual([]);
        // Maintenance refuses the hand-off; the run in flight ends.
        runner.pause("The server data is being replaced");
        expect(runner.handOff(target(), ["r2"])).toEqual([]);
        runner.resume();
        await until(() => runner.runningCount() === 0);
        pending[2].resolve({ type: "success", result: "late" });
        await until(() => runner.workingCount() === 0);
        expect(message("r2").translation).toBeUndefined();

        // At capacity the hand-off is best effort: nothing is queued or retried.
        chatBatch([{ op: "meta", set: {}, unset: ["translateBotOnly"] }]);
        const filling = Array.from({ length: MAX_RUNNING_TRANSLATIONS }, (_, i) => runner.translate(req(`m${i + 1}`)));
        await until(() => sent() === 3 + MAX_RUNNING_TRANSLATIONS);
        expect(runner.handOff(target(), ["r2"])).toEqual([]);
        expect(runner.runningCount()).toBe(MAX_RUNNING_TRANSLATIONS);
        for (const entry of pending.slice(3)) {
            entry.resolve({ type: "success", result: "번역" });
        }
        await Promise.all(filling);
        await until(() => runner.workingCount() === 0);
        expect(runner.handOff(target(), ["r2"])).toEqual(["r2"]);
        await until(() => sent() === 4 + MAX_RUNNING_TRANSLATIONS);
        pending.at(-1)!.resolve({ type: "success", result: "둘" });
        await until(() => runner.runningCount() === 0);
        expect(message("r2").translation?.text).toBe("둘");
    });

    it("answers a late follow with the end of a run that was cut off, and requests again for anyone else, a new text or another failure", async () => {
        const { runner } = build();
        enableAutoTranslation();
        const handOff = async (id: string) => {
            expect(runner.handOff(target(), [id])).toEqual([id]);
            await until(() => runner.runningCount() === 0);
        };
        const follow = (id: string) => runner.translate(req(id, { follow: true }));
        const cutOff = { ok: false, status: 502, error: llmMessages.cutOff.translation("Step 1") };
        fake.answer = async () => ({ type: "success", result: "하", endReason: "length" });
        await handOff("r1");
        expect(await follow("r1")).toEqual(cutOff);
        expect(calls).toHaveLength(1);
        expect(await runner.translate(req("r1"))).toEqual(cutOff);
        expect(calls).toHaveLength(2);
        expect(await follow("r1")).toEqual(cutOff);
        expect(calls).toHaveLength(2);
        fake.answer = async () => ({ type: "success", result: "하나" });
        chatBatch([{ op: "setText", id: "r1", text: "reply one, continued" }]);
        expect(await follow("r1")).toMatchObject({ ok: true, outcome: "applied" });
        expect(calls).toHaveLength(3);

        fake.answer = async () => ({ type: "fail", result: "provider down", noRetry: true });
        await handOff("r2");
        fake.answer = async () => ({ type: "success", result: "둘" });
        expect(await follow("r2")).toMatchObject({ ok: true, outcome: "applied" });
        expect(calls).toHaveLength(5);
    });

    it("supersedes an edited reply immediately and lets hand-off and later callers share its replacement", async () => {
        const { runner } = build();
        enableAutoTranslation();
        const pending = pendingAnswers();
        const first = runner.translate(req("r1"));
        await until(() => pending.length === 1);
        expect(runner.runningCount()).toBe(1);

        chatBatch([{ op: "setText", id: "r1", text: "reply one, continued" }]);
        expect(runner.handOff(target(), ["r1"])).toEqual(["r1"]);
        expect(calls[0].signal.aborted).toBe(true);
        const follower = runner.translate(req("r1"));
        expect(await first).toEqual({ ok: true, outcome: "ignored", translation: null });
        await until(() => pending.length === 2);
        expect(runner.runningCount()).toBe(1);
        expect(runner.workingCount()).toBe(2);
        expect(calls).toHaveLength(2);
        expect(JSON.stringify(calls[1].arg.formated)).toContain("reply one, continued");
        expect(calls[1].jobId).not.toBe(calls[0].jobId);
        // Draining the old provider leaves the replacement joinable.
        pending[0].resolve({ type: "success", result: "stale" });
        await until(() => runner.workingCount() === 1);
        expect(message("r1").translation).toBeUndefined();
        expect(runner.runningCount()).toBe(1);
        const late = runner.translate(req("r1", { force: true }));
        await tick();
        expect(calls).toHaveLength(2);

        pending[1].resolve({ type: "success", result: "이어서" });
        const results = await Promise.all([follower, late]);
        expect(results[0]).toMatchObject({
            ok: true,
            outcome: "applied",
            translation: { text: "이어서", sourceHash: translationSourceHash("reply one, continued") },
        });
        expect(results[1]).toEqual(results[0]);
        expect(message("r1").translation).toEqual(results[0].ok ? results[0].translation : null);
        await until(() => runner.runningCount() === 0 && runner.workingCount() === 0);

        // Deleting the chat before replacement admission leaves the original result superseded.
        const again = runner.translate(req("r2", { force: true }));
        await until(() => pending.length === 3);
        chatBatch([{ op: "setText", id: "r2", text: "reply two, continued" }]);
        const chained = runner.translate(req("r2"));
        expect(calls[2].signal.aborted).toBe(true);
        deleteChat();
        expect(await again).toEqual({ ok: true, outcome: "ignored", translation: null });
        expect(await chained).toEqual({ ok: false, status: 404, error: "The job's chat no longer exists" });
        expect(runner.workingCount()).toBe(1);
        pending[2].resolve({ type: "success", result: "stale" });
        await until(() => runner.workingCount() === 0);
        expect(calls).toHaveLength(3);
        expect(runner.runningCount()).toBe(0);
    });
});
