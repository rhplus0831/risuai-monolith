// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { createTranslatorPreset } from "../../../shared/translatorPresets.ts";
import { type ChangeFeed, createChangeFeed } from "../data/changeFeed.ts";
import type { TranslationFrame } from "../translation/runner.ts";
import { CHAT, createTranslationRunnerHarness, m, silenceTranslationLogs } from "./translateHarness.ts";

silenceTranslationLogs();

/**
 * What the feed carries from the moment of the call: the runner's translation frames, and a log of
 * them with the store's `change` frames in publication order.
 */
function watch(feed: ChangeFeed) {
    const frames: TranslationFrame[] = [];
    const log: string[] = [];
    feed.subscribe((event) => {
        if (event.type === "translation") {
            frames.push(event);
            log.push(event.state === "ended" ? `ended ${event.outcome}` : "running");
        } else if (event.type === "change") {
            log.push("change");
        }
    });
    const running = () =>
        frames.flatMap((frame) =>
            frame.state === "running"
                ? [[frame.part ? `${frame.part.index}/${frame.part.total}` : "-", frame.retry ?? 0].join(" retry ")]
                : [],
        );
    return { frames, log, running };
}

const target = (messageId: string) => ({ characterId: "c", chatId: "k", messageId });

describe("the translation runner's progress on the feed", () => {
    const { build, calls, chatBatch, deleteChat, fake, message, patch, pendingAnswers, req, until } =
        createTranslationRunnerHarness();

    /** Two steps; `sendTextAsIs` sends the whole source as one batch. */
    function useTwoSteps(sendTextAsIs?: boolean) {
        const preset = createTranslatorPreset("Two", {
            id: "two",
            steps: [{ prompt: "A {{slot::content}}" }, { prompt: "B {{slot::prev}}" }],
            sendTextAsIs,
        });
        patch("translatorPresets", { items: [preset], selectedId: preset.id });
    }

    it("publishes running at the start and ended after its write's change frame; a joiner publishes nothing, and a single request shows no part", async () => {
        let clock = 1_000;
        const feed = createChangeFeed();
        const { runner, store } = build({ feed, now: () => clock });
        const seen = watch(feed);
        const pending = pendingAnswers();
        const result = runner.translate(req("m0"));
        const runId = seen.frames[0]?.runId;
        expect(seen.frames).toEqual([
            {
                type: "translation",
                epoch: store.epoch(),
                state: "running",
                runId: expect.stringMatching(/^translate-/),
                characterId: "c",
                chatId: "k",
                messageId: "m0",
                startedAt: 1_000,
                at: 1_000,
            },
        ]);
        clock = 1_500;
        const joined = runner.translate(req("m0"));
        await until(() => pending.length === 1);
        // The run's requests carry its id; the hello snapshot samples the run now.
        expect(calls[0].jobId).toBe(runId);
        expect(runner.snapshot()).toEqual([
            { runId, characterId: "c", chatId: "k", messageId: "m0", startedAt: 1_000, at: 1_500 },
        ]);
        pending[0].resolve({ type: "success", result: "번역" });
        expect(await result).toMatchObject({ ok: true, outcome: "applied" });
        expect(await joined).toMatchObject({ ok: true, outcome: "applied" });
        expect(seen.log).toEqual(["running", "change", "ended applied"]);
        expect(seen.frames[1]).toEqual({
            type: "translation",
            epoch: store.epoch(),
            state: "ended",
            runId,
            characterId: "c",
            chatId: "k",
            messageId: "m0",
            outcome: "applied",
        });
        expect(runner.snapshot()).toEqual([]);
    });

    it("ends a failed run as failed, a 404 or 409 end and a superseded run as ignored, each once, and the replacement under a new id", async () => {
        const feed = createChangeFeed();
        const { runner } = build({ feed });
        const seen = watch(feed);
        const ended = () => seen.frames.flatMap((frame) => (frame.state === "ended" ? [frame.outcome] : []));

        fake.answer = async () => ({ type: "fail", result: "upstream said no", noRetry: true });
        expect(await runner.translate(req("m0"))).toMatchObject({ ok: false, status: 502 });
        expect(ended()).toEqual(["failed"]);

        const pending = pendingAnswers();
        const gone = runner.translate(req("m1"));
        await until(() => pending.length === 1);
        chatBatch([{ op: "remove", ids: ["m1"] }]);
        pending[0].resolve({ type: "success", result: "번역" });
        expect(await gone).toMatchObject({ ok: false, status: 404 });
        expect(ended()).toEqual(["failed", "ignored"]);

        const replaced = runner.translate(req("m2"));
        await until(() => pending.length === 2);
        // The chat is recreated under the same id before the write: 409.
        deleteChat();
        chatBatch([{ op: "create", chat: CHAT as never }], null);
        pending[1].resolve({ type: "success", result: "번역" });
        expect(await replaced).toMatchObject({ ok: false, status: 409 });
        expect(ended()).toEqual(["failed", "ignored", "ignored"]);

        const old = runner.translate(req("m3"));
        await until(() => pending.length === 3);
        const oldId = seen.frames.at(-1)!.runId;
        chatBatch([{ op: "setText", id: "m3", text: "edited" }]);
        const replacement = runner.translate(req("m3"));
        expect(await old).toEqual({ ok: true, outcome: "ignored", translation: null });
        await until(() => pending.length === 4);
        const newer = seen.frames.at(-1)!;
        expect(newer).toMatchObject({ state: "running", messageId: "m3" });
        expect(newer.runId).not.toBe(oldId);
        expect(seen.frames.filter((frame) => frame.runId === oldId).map((frame) => frame.state)).toEqual([
            "running",
            "ended",
        ]);
        expect(ended()).toEqual(["failed", "ignored", "ignored", "ignored"]);

        // Maintenance ends the replacement: a 503 is a failure.
        runner.pause("The server data is being replaced");
        expect(await replacement).toMatchObject({ ok: false, status: 503 });
        expect(ended()).toEqual(["failed", "ignored", "ignored", "ignored", "failed"]);
        for (const entry of pending) entry.resolve({ type: "success", result: "late" });
        await until(() => runner.workingCount() === 0);
        expect(seen.frames.filter((frame) => frame.state === "running")).toHaveLength(5);
    });

    it("counts parts over batches times steps, plans them before the first request, and keeps a batch's fallback requests in it", async () => {
        const feed = createChangeFeed();
        const { runner } = build({ feed });
        useTwoSteps();
        const long = `${"a".repeat(4000)}\n\n${"b".repeat(4000)}`;
        chatBatch([
            {
                op: "append",
                messages: [m("long", long, "char"), m("short", "one\n\ntwo", "char")],
                anchor: { end: true },
            },
        ]);
        const seen = watch(feed);
        const pending = pendingAnswers();
        const result = runner.translate(req("long"));
        // The start frame already names the first of four parts.
        expect(seen.running()).toEqual(["1/4 retry 0"]);
        await until(() => pending.length === 1);
        expect(runner.snapshot()[0]?.part).toEqual({ index: 1, total: 4 });
        for (let i = 0; i < 4; i++) {
            await until(() => pending.length === i + 1);
            pending[i].resolve({ type: "success", result: `out ${i}` });
        }
        expect(await result).toMatchObject({ ok: true, outcome: "applied" });
        expect(seen.running()).toEqual(["1/4 retry 0", "2/4 retry 0", "3/4 retry 0", "4/4 retry 0"]);

        // One batch of two paragraphs whose framed answer is unusable: the per-chunk fallback requests
        // count as that batch's parts.
        seen.frames.length = 0;
        let answered = 0;
        fake.answer = async () => ({ type: "success", result: answered++ < 2 ? "unframed" : "ok" });
        expect(await runner.translate(req("short"))).toMatchObject({ ok: true, outcome: "applied" });
        expect(calls).toHaveLength(4 + 6);
        expect(seen.running()).toEqual([
            "1/2 retry 0",
            "2/2 retry 0",
            "1/2 retry 0",
            "2/2 retry 0",
            "1/2 retry 0",
            "2/2 retry 0",
        ]);

        // Send Text As-Is is one batch.
        useTwoSteps(true);
        seen.frames.length = 0;
        fake.answer = async () => ({ type: "success", result: "번역" });
        expect(await runner.translate(req("long", { force: true }))).toMatchObject({ ok: true });
        expect(seen.running()).toEqual(["1/2 retry 0", "2/2 retry 0"]);
    });

    it("shows no part for one step over one batch, also when that batch falls back to one request per paragraph", async () => {
        const feed = createChangeFeed();
        const { runner } = build({ feed });
        chatBatch([{ op: "append", messages: [m("short", "one\n\ntwo", "char")], anchor: { end: true } }]);
        const seen = watch(feed);
        let answered = 0;
        fake.answer = async () => ({ type: "success", result: answered++ === 0 ? "unframed" : "ok" });
        expect(await runner.translate(req("short"))).toMatchObject({ ok: true, outcome: "applied" });
        expect(calls).toHaveLength(3);
        expect(seen.running()).toEqual(["- retry 0"]);
    });

    it("counts the re-sent attempts of the current request, an adapter's own re-sends included, and starts again at the next part", async () => {
        const feed = createChangeFeed();
        const { runner } = build({ feed });
        useTwoSteps();
        patch("providers", { requestRetrys: 2 });
        const seen = watch(feed);
        const pending = pendingAnswers();
        const result = runner.translate(req("m0"));
        await until(() => pending.length === 1);
        // The provider adapter re-sends on its own and reports it through the request spec.
        calls[0].reportRetry!();
        expect(runner.snapshot()[0]).toMatchObject({ part: { index: 1, total: 2 }, retry: 1 });
        pending[0].resolve({ type: "fail", result: "overloaded" });
        await until(() => pending.length === 2);
        pending[1].resolve({ type: "success", result: "draft" });
        await until(() => pending.length === 3);
        pending[2].resolve({ type: "success", result: "번역" });
        expect(await result).toMatchObject({ ok: true, outcome: "applied" });
        expect(seen.running()).toEqual(["1/2 retry 0", "1/2 retry 1", "1/2 retry 2", "2/2 retry 0"]);
        // Nothing follows the end.
        calls[2].reportRetry!();
        expect(seen.log.at(-1)).toBe("ended applied");
    });

    it("cancel ends the run for every caller with 409 cancelled, writes nothing, keeps its work counted, and lets a new run start at once", async () => {
        const feed = createChangeFeed();
        const { runner } = build({ feed });
        const seen = watch(feed);
        const pending = pendingAnswers();
        const first = runner.translate(req("m0"));
        const joiner = runner.translate(req("m0"));
        await until(() => pending.length === 1);
        expect(runner.cancel(target("m0"))).toBe(true);
        expect(calls[0].signal.aborted).toBe(true);
        // The next request is a new run, not a join of the cancelled one.
        const next = runner.translate(req("m0"));
        expect(runner.cancel(target("m1"))).toBe(false);
        const cancelled = { ok: false, status: 409, error: "cancelled" };
        expect(await first).toEqual(cancelled);
        expect(await joiner).toEqual(cancelled);
        await until(() => pending.length === 2);
        expect(runner.workingCount()).toBe(2);
        pending[0].resolve({ type: "success", result: "late" });
        await until(() => runner.workingCount() === 1);
        expect(message("m0").translation).toBeUndefined();
        pending[1].resolve({ type: "success", result: "번역" });
        expect(await next).toMatchObject({ ok: true, outcome: "applied", translation: { text: "번역" } });
        const [a, b] = [seen.frames[0].runId, seen.frames[1].runId];
        expect(a).not.toBe(b);
        expect(seen.frames.map((frame) => [frame.runId === a ? "a" : "b", frame.state])).toEqual([
            ["a", "running"],
            ["b", "running"],
            ["a", "ended"],
            ["b", "ended"],
        ]);
        expect(seen.frames[2]).toMatchObject({ state: "ended", outcome: "cancelled" });
        expect(seen.log).toEqual(["running", "running", "ended cancelled", "change", "ended applied"]);
        // With no run in flight there is nothing to cancel.
        expect(runner.cancel(target("m0"))).toBe(false);
    });

    it("publishes and samples only in the run's epoch, and a publisher that throws never reaches the run", async () => {
        const logged = vi.spyOn(console, "error").mockImplementation(() => {});
        const frames: TranslationFrame[] = [];
        const { runner, store } = build({
            publishTranslation: (frame) => {
                frames.push(frame);
                throw new Error("socket gone with details");
            },
        });
        useTwoSteps();
        expect(await runner.translate(req("m0"))).toMatchObject({ ok: true, outcome: "applied" });
        expect(message("m0").translation?.text).toBe("번역");
        expect(frames.map((frame) => frame.state)).toEqual(["running", "running", "ended"]);
        expect(logged).toHaveBeenCalledWith("[translate] progress publish failed:", "Error");
        expect(logged.mock.calls.flat().join(" ")).not.toContain("details");

        const pending = pendingAnswers();
        const result = runner.translate(req("m1"));
        await until(() => pending.length === 1);
        expect(runner.snapshot()).toHaveLength(1);
        frames.length = 0;
        const epoch = vi.spyOn(store, "epoch").mockReturnValue("replaced");
        expect(runner.snapshot()).toEqual([]);
        runner.pause("The server data is being replaced");
        expect(await result).toMatchObject({ ok: false, status: 503 });
        expect(frames).toEqual([]);
        epoch.mockRestore();
        pending[0].resolve({ type: "success", result: "late" });
        await until(() => runner.workingCount() === 0);
        logged.mockRestore();
    });
});
