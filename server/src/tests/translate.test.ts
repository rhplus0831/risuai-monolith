// @vitest-environment node
import type http from "node:http";
import { serve } from "@hono/node-server";
import { afterEach, describe, expect, it, vi, type MockInstance } from "vitest";
import type { ChatOp } from "../../../shared/chats.ts";
import type { MessageTranslation } from "../../../shared/database.ts";
import { translationSourceHash } from "../../../shared/translation/hash.ts";
import { createTranslatorPreset } from "../../../shared/translatorPresets.ts";
import type { GenerationRunner, RunningJob } from "../jobs/generationJobs.ts";
import * as localModels from "../prompt/transformers.ts";
import { translateMessageCancelPath } from "../../../shared/translation/route.ts";
import { TRANSLATION_DEADLINE_MS, type TranslateMessageRequest } from "../translation/runner.ts";
import { allowListenerOrigin, createResourceTestClient, type ResourceTestClient, waitFor } from "./testSupport.ts";
import { deferred, group, m, silenceTranslationLogs, tr } from "./translateHarness.ts";

const TRANSLATE = "/api/translate/message";

silenceTranslationLogs();

describe("POST /api/translate/message with the Echo model", () => {
    let client: ResourceTestClient;
    let ids = { presetId: "", modelPresetId: "", personaId: "" };
    /** What the fake generation runner does for the next job (a test sets it). */
    let jobRun: (job: RunningJob) => Promise<void> = async () => {};
    const generationRunner: GenerationRunner = (job) => jobRun(job);

    /** Every hold of the test (provider answers, fake generation jobs), released before the client closes. */
    const holds: (() => void)[] = [];
    afterEach(async () => {
        jobRun = async () => {};
        for (const release of holds.splice(0)) release();
        await client?.close();
    });

    type Single = { revision: string; data: any };
    const single = async (kind: string) => (await (await client.get(kind, "main")).json()) as Single;
    const write = async (kind: string, data: unknown) => {
        const current = await single(kind);
        const res = await client.put(kind, "main", { baseRevision: current.revision, data });
        expect(res.status, `${kind}: ${await res.clone().text()}`).toBe(200);
    };
    const patch = async (kind: string, fields: Record<string, unknown>) => {
        const current = await single(kind);
        await write(kind, { ...current.data, ...fields });
    };
    const readChat = async (chatId = "k") =>
        (
            (await (
                await client.json("/api/resources/read", { chats: [{ characterId: "c", id: chatId }] })
            ).json()) as any
        ).chats[0] as {
            revision: string;
            data: { message: { chatId: string; data: string; translation?: MessageTranslation }[] };
        };
    const message = async (id: string, chatId = "k") =>
        (await readChat(chatId)).data.message.find((entry) => entry.chatId === id)!;
    const chatBatch = async (chatId: string, ops: ChatOp[]) => {
        const current = await readChat(chatId);
        const res = await client.json("/api/resources/batch", { chats: [group(chatId, current.revision, ops)] });
        expect(res.status, await res.clone().text()).toBe(200);
    };

    /**
     * A server whose default profile is the Echo model (`pong`, no delay), with `translator: "ko"`, a
     * character `c` (with a translator note) holding the bound chat `k` (`u`: "hi", `r`: "reply") and
     * the unbound chat `loose` (`a`: "alpha", `b`: "beta"). An aborted generation job gets a
     * ten-minute grace, so no 5 s deadline races a test that holds its runner.
     */
    async function seed(echo: { echoMessage?: string } = {}) {
        client = await createResourceTestClient({ generationRunner, generationAbortGraceMs: 10 * 60_000 });
        ids = {
            presetId: (await single("presets")).data[0].id,
            modelPresetId: (await single("modelPresets")).data[0].id,
            personaId: (await single("personas")).data[0].id,
        };
        const profiles = await single("modelProfiles");
        profiles.data[0] = { ...profiles.data[0], modelId: "echo_model" };
        await write("modelProfiles", profiles.data);
        await patch("providers", { echoMessage: "pong", echoDelay: 0, requestRetrys: 0, ...echo });
        await patch("memoryTranslateMedia", { translator: "ko" });
        const seeded = await client.json("/api/resources/batch", {
            ops: [
                {
                    kind: "characters",
                    id: "c",
                    baseRevision: null,
                    data: { chaId: "c", name: "Cara", translatorNote: "keep names" },
                },
            ],
            chats: [
                group("k", null, [
                    {
                        op: "create",
                        chat: {
                            name: "K",
                            modelPresetId: ids.modelPresetId,
                            promptPresetId: ids.presetId,
                            bindedPersona: ids.personaId,
                            message: [m("u", "hi"), m("r", "reply", "char")],
                        } as never,
                    },
                ]),
                group("loose", null, [
                    { op: "create", chat: { name: "L", message: [m("a", "alpha"), m("b", "beta", "char")] } as never },
                ]),
            ],
        });
        expect(seeded.status, await seeded.clone().text()).toBe(200);
    }

    const req = (messageId: string, extra: Record<string, unknown> = {}, chatId = "k") => ({
        characterId: "c",
        chatId,
        messageId,
        ...ids,
        ...extra,
    });
    const translate = async (body: unknown, epoch?: string | null) => {
        const res = await client.json(TRANSLATE, body, {}, epoch);
        let parsed: any = null;
        try {
            parsed = await res.json();
        } catch {}
        return { status: res.status, body: parsed, headers: res.headers };
    };
    const runner = () => client.context.translationRunner;

    it("returns characterVersionGone without translating a chat whose snapshot is missing", async () => {
        await seed();
        await chatBatch("k", [{ op: "meta", set: { characterVersionId: "gone" } }]);
        const before = await readChat();
        const result = await translate(req("r"));
        expect(result.status).toBe(409);
        expect(result.body).toEqual({ error: "characterVersionGone", versionId: "gone" });
        expect(await readChat()).toEqual(before);
    });
    /** The chat's stored revision number: one more per applied write. */
    const revisionOf = async (chatId = "k") => Number((await readChat(chatId)).revision.split(":")[2]);

    /**
     * Holds the runs' provider answers: every request-layer call (`runInJob`) runs the real request
     * (Echo, no delay), then waits for `release` before the run sees the answer. `answered` resolves
     * at the first held answer; `calls` counts the provider requests; `restore` ends the holding.
     */
    function holdProvider() {
        const llm = client.context.llmRequests;
        // A later hold replaces an earlier one (whose spy would otherwise call itself).
        if (vi.isMockFunction(llm.runInJob)) llm.runInJob.mockRestore();
        const runInJob = llm.runInJob;
        let answered!: () => void;
        const reached = new Promise<void>((resolve) => (answered = resolve));
        let release!: () => void;
        const released = new Promise<void>((resolve) => (release = resolve));
        holds.push(release);
        const spy = vi.spyOn(llm, "runInJob").mockImplementation(async (spec) => {
            const answer = await runInJob.call(llm, spec);
            answered();
            await released;
            return answer;
        });
        return { answered: reached, release, calls: () => spy.mock.calls.length, restore: () => spy.mockRestore() };
    }
    /** Resolves once the runner took a request matching `match` (a join is decided in that call). */
    function admitted(match: (request: TranslateMessageRequest) => boolean) {
        const target = runner();
        const translate = target.translate;
        let seen!: () => void;
        const taken = new Promise<void>((resolve) => (seen = resolve));
        vi.spyOn(target, "translate").mockImplementation((request) => {
            const result = translate.call(target, request);
            if (match(request)) seen();
            return result;
        });
        return taken;
    }
    /** Passes a few immediate turns of the event loop, so promise continuations already due have run. */
    const turns = async (count = 5) => {
        for (let i = 0; i < count; i++) await new Promise((resolve) => setImmediate(resolve));
    };

    /** Creates a `send` job on chat `k` for the fake runner; returns its id. */
    async function createJob() {
        const res = await client.json("/api/generations", {
            kind: "send",
            clientId: "tab",
            context: {
                characterId: "c",
                chatId: "k",
                ...ids,
                input: "",
                chatRevision: (await readChat()).revision,
            },
        });
        expect(res.status, await res.clone().text()).toBe(200);
        return ((await res.json()) as { jobId: string }).jobId;
    }
    const jobState = async (jobId: string) =>
        ((await (await client.request(`/api/generations/${jobId}?clientId=tab`)).json()) as { state: string }).state;
    /** Polls the owner's status until the job is no longer running. */
    const jobEnded = (jobId: string) => waitFor(async () => (await jobState(jobId)) !== "running");
    /** A job that locks `messageId` and holds it until the returned `release` is called. */
    function lockingJob(messageId: string) {
        let locked!: () => void;
        let release!: () => void;
        const held = new Promise<void>((resolve) => (locked = resolve));
        const released = new Promise<void>((resolve) => (release = resolve));
        holds.push(release);
        jobRun = async (job) => {
            job.write(() => ({
                chats: [group("k", job.context.chatRevision, [{ op: "begin", id: messageId, generationId: "g1" }])],
            }));
            locked();
            await released;
        };
        return { held, release };
    }

    it("translates a stored message, answers the stored translation as fresh, and retranslates with force", async () => {
        await seed();
        const applied = await translate(req("r"));
        expect(applied.status, JSON.stringify(applied.body)).toBe(200);
        expect(applied.headers.get("cache-control")).toBe("no-store");
        expect(applied.headers.get("vary")).toContain("Accept-Encoding");
        const selected = (await single("translatorPresets")).data as { selectedId: string };
        expect(applied.body).toEqual({
            outcome: "applied",
            translation: {
                text: "pong",
                sourceHash: translationSourceHash("reply"),
                presetId: selected.selectedId,
                targetLanguage: "ko",
                translatedAt: expect.any(Number),
            },
        });
        expect((await message("r")).translation).toEqual(applied.body.translation);
        expect(runner().runningCount()).toBe(0);

        // Not forced: the stored translation, without a request (the Echo text changed meanwhile).
        await patch("providers", { echoMessage: "pong2" });
        const fresh = await translate(req("r"));
        expect(fresh.body).toEqual({ outcome: "fresh", translation: applied.body.translation });
        const forced = await translate(req("r", { force: true }));
        expect(forced.body).toMatchObject({ outcome: "applied", translation: { text: "pong2" } });
        expect((await message("r")).translation?.text).toBe("pong2");
        // The other message is untouched; the user message translates too.
        expect((await message("u")).translation).toBeUndefined();
        expect((await translate(req("u"))).body).toMatchObject({ outcome: "applied", translation: { text: "pong2" } });
    });

    it("ignores a forced translation when a hand edit was saved during the run", async () => {
        await seed();
        await chatBatch("k", [{ op: "setTranslation", id: "r", translation: tr("Original translation", "reply") }]);
        const held = holdProvider();
        const pending = translate(req("r", { force: true }));
        await held.answered;
        const saved = tr("A newer hand correction", "reply", { translatedAt: 2, edited: true });
        await chatBatch("k", [{ op: "setTranslation", id: "r", translation: saved }]);
        const revision = await revisionOf();

        held.release();
        expect(await pending).toMatchObject({ status: 200, body: { outcome: "ignored", translation: null } });
        expect((await message("r")).translation).toEqual(saved);
        expect(await revisionOf()).toBe(revision);
    });

    it("refuses to replace a hand edit the request does not name, and replaces the one it names", async () => {
        await seed();
        const saved = tr("A hand correction", "reply", { edited: true });
        await chatBatch("k", [{ op: "setTranslation", id: "r", translation: saved }]);
        const replaces = translationSourceHash("The translation the tab still shows");
        const refused = await translate(req("r", { force: true, replaces }));
        expect(refused).toMatchObject({ status: 409, body: { error: "editedTranslation" } });
        expect((await message("r")).translation).toEqual(saved);

        const agreed = await translate(req("r", { force: true, replaces: refused.body.edit }));
        expect(agreed.body).toMatchObject({ outcome: "applied", translation: { text: "pong" } });
    });

    it("ignores a translation whose source text changed during the run and stores nothing", async () => {
        await seed();
        const held = holdProvider();
        const pending = translate(req("r"));
        await held.answered;
        await chatBatch("k", [{ op: "setText", id: "r", text: "edited" }]);
        held.release();
        expect(await pending).toMatchObject({ status: 200, body: { outcome: "ignored", translation: null } });
        const after = await message("r");
        expect(after.data).toBe("edited");
        expect(after.translation).toBeUndefined();
        expect(runner().workingCount()).toBe(0);
    });

    it("refuses translations requested while trashed and superseded replacements when trashed mid-flight", async () => {
        await seed();
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        const held = holdProvider();
        try {
            const first = translate(req("r"));
            await held.answered;
            await chatBatch("k", [{ op: "setText", id: "r", text: "continued reply" }]);
            const joined = admitted((request) => request.messageId === "r" && request.force === true);
            const followUp = translate(req("r", { force: true }));
            await joined;
            expect(await first).toMatchObject({ status: 200, body: { outcome: "ignored", translation: null } });
            await turns();
            expect(held.calls()).toBe(2);
            const trash = await client.chatTrash("trash", {
                characterId: "c",
                chatId: "k",
                revision: (await readChat()).revision,
            });
            expect(trash.status, await trash.clone().text()).toBe(200);
            const direct = translate(req("u"));

            held.release();
            const [directResult, followUpResult] = await Promise.all([direct, followUp]);
            const refused = { status: 409, body: { error: "chatTrashed" } };
            expect([directResult, followUpResult]).toMatchObject([refused, refused]);
            expect(held.calls()).toBe(2);
            expect((await readChat()).data.message.map(({ translation }) => translation)).toEqual([
                undefined,
                undefined,
            ]);
        } finally {
            held.release();
            vi.useRealTimers();
        }
    });

    it("joins a run in flight (one run, the same result, whatever the joiner's force) after the joiner's ids pass the display binding and exist", async () => {
        await seed();
        const held = holdProvider();
        const joined = admitted((request) => request.force === true);
        const before = await revisionOf();
        const first = translate(req("r"));
        await held.answered;
        const joiner = translate(req("r", { force: true }));
        await joined;
        // A joiner whose ids are not the bound chat's, and one naming a record that does not exist.
        expect(await translate(req("r", { modelPresetId: "other" }))).toMatchObject({
            status: 409,
            body: { error: "chatBindingMismatch" },
        });
        expect(runner().runningCount()).toBe(1);
        held.release();
        const results = await Promise.all([first, joiner]);
        expect(results[0].status).toBe(200);
        expect(results[0].body).toMatchObject({ outcome: "applied", translation: { text: "pong" } });
        expect(results[1].body).toEqual(results[0].body);
        expect(runner().runningCount()).toBe(0);
        expect(runner().workingCount()).toBe(0);
        // One run: one provider request and one stored write for both callers.
        expect(held.calls()).toBe(1);
        expect(await revisionOf()).toBe(before + 1);

        // The unbound chat takes the sent ids: a joiner's must still name existing records.
        const heldLoose = holdProvider();
        const loose = translate(req("a", {}, "loose"));
        await heldLoose.answered;
        expect(await translate(req("a", { personaId: "nope" }, "loose"))).toMatchObject({
            status: 404,
            body: { error: "The request's preset, model preset, or persona no longer exists" },
        });
        heldLoose.release();
        expect((await loose).body).toMatchObject({ outcome: "applied" });
        expect((await message("a", "loose")).translation?.text).toBe("pong");
        expect(heldLoose.calls()).toBe(1);
    });

    it("refuses a message a generation owns: before the run (409 generating) and at the write when the lock was taken meanwhile", async () => {
        await seed();
        const held = lockingJob("r");
        const jobId = await createJob();
        await held.held;
        expect(await translate(req("r"))).toMatchObject({ status: 409, body: { error: "generating" } });
        // The other message of the chat is free.
        expect((await translate(req("u"))).body).toMatchObject({ outcome: "applied" });
        held.release();
        await jobEnded(jobId);
        expect((await translate(req("r"))).body).toMatchObject({ outcome: "applied" });

        // A lock taken during the run: the write conflicts with reason generating, nothing stored.
        await patch("providers", { echoMessage: "late" });
        await chatBatch("k", [{ op: "setTranslation", id: "u", translation: null }]);
        const provider = holdProvider();
        const pending = translate(req("u"));
        await provider.answered;
        const second = lockingJob("u");
        const secondJob = await createJob();
        await second.held;
        provider.release();
        expect(await pending).toMatchObject({ status: 409, body: { error: "generating" } });
        expect((await message("u")).translation).toBeUndefined();
        second.release();
        await jobEnded(secondJob);
    });

    it("answers 400, not 500, when the body stream fails without a declared length", async () => {
        client = await createResourceTestClient();
        const res = await client.request(TRANSLATE, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: new ReadableStream<Uint8Array>({
                start(controller) {
                    controller.enqueue(new TextEncoder().encode('{"characterId":'));
                    controller.error(new DOMException("The client went away", "AbortError"));
                },
            }),
            duplex: "half",
        } as RequestInit);
        expect(res.status).toBe(400);
        expect(await res.json()).toEqual({ error: "Invalid JSON body" });
    });

    it("answers 400 with Invalid JSON body when a declared-length upload fails during the JSON read", async () => {
        client = await createResourceTestClient();
        let sent = false;
        const res = await client.request(TRANSLATE, {
            method: "POST",
            headers: { "content-type": "application/json", "content-length": "128" },
            body: new ReadableStream<Uint8Array>(
                {
                    pull(controller) {
                        if (!sent) {
                            sent = true;
                            controller.enqueue(new TextEncoder().encode('{"characterId":'));
                        } else {
                            controller.error(new DOMException("The client went away", "AbortError"));
                        }
                    },
                },
                { highWaterMark: 0 },
            ),
            duplex: "half",
        } as RequestInit);
        expect(res.status).toBe(400);
        expect(await res.json()).toEqual({ error: "Invalid JSON body" });
    });

    it("preserves WebLLM queue-full and queue-wait refusal statuses in the HTTP response", async () => {
        // Hold both deadline clocks still while the real request layer reaches the model process boundary.
        vi.useFakeTimers({ toFake: ["Date", "performance", "setTimeout", "clearTimeout"] });
        const createdModels = vi.spyOn(localModels, "createTransformers");
        let inference: MockInstance<localModels.TransformersService["runTextGeneration"]> | undefined;
        try {
            await seed();
            const transformers: localModels.TransformersService = createdModels.mock.results[0].value;
            createdModels.mockRestore();
            const profiles = await single("modelProfiles");
            profiles.data[0] = { ...profiles.data[0], modelId: "hf:::test/translation-model" };
            await write("modelProfiles", profiles.data);
            inference = vi.spyOn(transformers, "runTextGeneration");
            for (const [error, status] of [
                [new localModels.TransformersQueueFullError(), 429],
                [new localModels.TransformersQueueWaitError(), 503],
            ] as const) {
                inference.mockRejectedValue(error);
                const res = await translate(req("u"));
                expect.soft(res.status, error.name).toBe(status);
                expect((await message("u")).translation).toBeUndefined();
            }
        } finally {
            inference?.mockRestore();
            createdModels.mockRestore();
            vi.useRealTimers();
        }
    });

    it("the route: authentication before the body, the body rules, the epoch, the 16 KiB cap, missing records, and the binding mismatch", async () => {
        await seed();
        const oversized = JSON.stringify({ ...req("r"), pad: "x".repeat(17 * 1024) });
        // The JWT failure bodies are the auth store's (400); the oversized body is not read first.
        const denied = await client.request(TRANSLATE, {
            method: "POST",
            headers: {
                "content-type": "application/json",
                "risu-auth": await client.signer.jwt({ breakSignature: true }),
            },
            body: oversized,
        });
        expect(denied.status).toBe(400);
        expect(await denied.json()).toEqual({ error: "Invalid Signature" });
        const tooLarge = await client.request(TRANSLATE, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: oversized,
        });
        expect(tooLarge.status).toBe(413);
        expect(await tooLarge.json()).toEqual({ error: "Request body too large" });

        expect(await translate({})).toMatchObject({ status: 400, body: { error: "characterId must be an id" } });
        expect(await translate({ ...req("r"), personaId: 3 })).toMatchObject({
            status: 400,
            body: { error: "personaId must be an id" },
        });
        expect(await translate(req("r", { force: "yes" }))).toMatchObject({
            status: 400,
            body: { error: "force must be a boolean" },
        });
        expect(await translate(req("r", { force: true, replaces: 3 }))).toMatchObject({
            status: 400,
            body: { error: "replaces must be a string or null" },
        });
        expect(await translate(req("r", { follow: "yes" }))).toMatchObject({
            status: 400,
            body: { error: "follow must be a boolean" },
        });
        expect(await translate([])).toMatchObject({ status: 400, body: { error: "The body must be an object" } });
        expect(await translate(req("r"), "stale")).toMatchObject({
            status: 412,
            body: { error: "EpochMismatch", epoch: client.epoch },
        });
        expect(await translate(req("r"), null)).toMatchObject({ status: 412 });

        expect(await translate(req("zz"))).toMatchObject({
            status: 404,
            body: { error: "The message no longer exists" },
        });
        expect(await translate(req("r", {}, "gone"))).toMatchObject({ status: 404 });
        expect(await translate(req("r", { characterId: "nobody" }))).toMatchObject({ status: 404 });
        // The unbound chat takes the sent ids, which must name records.
        expect(await translate(req("a", { personaId: "nope" }, "loose"))).toMatchObject({
            status: 404,
            body: { error: "The job's persona no longer exists" },
        });
        expect(await translate(req("a", { presetId: "nope" }, "loose"))).toMatchObject({ status: 404 });
        // The bound chat: an id that is not the bound one is a mismatch even when it names no record.
        expect(await translate(req("r", { modelPresetId: "other" }))).toMatchObject({
            status: 409,
            body: { error: "chatBindingMismatch" },
        });
        expect(await translate(req("r", { presetId: "other" }))).toMatchObject({ status: 409 });
        // Nothing of the above wrote anything.
        expect((await message("r")).translation).toBeUndefined();
        expect((await message("a", "loose")).translation).toBeUndefined();
    });

    it("maintenance ends a run at once (503, Retry-After), refuses new ones while it lasts, also while the jobs' listener waits, and the ended run never writes", async () => {
        await seed();
        const held = holdProvider();
        const pending = translate(req("r"));
        await held.answered;
        let inside: Awaited<ReturnType<typeof translate>> | undefined;
        await client.context.snapshots.withMaintenance(async () => {
            inside = await translate(req("u"));
        });
        // The run ended while its answer is still held: it did not wait for the provider.
        const ended = await pending;
        expect(ended.status).toBe(503);
        expect(ended.body).toEqual({ error: "The server data is being replaced" });
        expect(ended.headers.get("retry-after")).toBe("5");
        expect(inside).toMatchObject({ status: 503, body: { error: "The server data is being replaced" } });
        expect(runner().runningCount()).toBe(0);
        expect(runner().workingCount()).toBe(1);
        // The held answer arrives after the run ended: once it settles, nothing is stored.
        const before = await revisionOf();
        held.release();
        await waitFor(() => runner().workingCount() === 0);
        expect((await message("r")).translation).toBeUndefined();
        expect(await revisionOf()).toBe(before);
        // Admission reopened with the maintenance's end.
        held.restore();
        expect((await translate(req("r"))).body).toMatchObject({ outcome: "applied" });

        // The jobs' listener (registered after the runner's) aborts the running jobs and waits for
        // their end before the gate closes: translations are refused during that wait.
        let abortSeen!: () => void;
        let release!: () => void;
        const aborted = new Promise<void>((resolve) => (abortSeen = resolve));
        const released = new Promise<void>((resolve) => (release = resolve));
        holds.push(release);
        jobRun = async (job) => {
            job.signal.addEventListener("abort", () => abortSeen(), { once: true });
            await released;
        };
        await createJob();
        const maintenance = client.context.snapshots.withMaintenance(async () => {});
        await aborted;
        expect(await translate(req("u"))).toMatchObject({ status: 503 });
        release();
        await maintenance;
        expect((await translate(req("u"))).body).toMatchObject({ outcome: "applied" });
    });

    it("shutdown ends a run (503) and refuses new ones; dispose waits for the work still settling", async () => {
        await seed();
        const held = holdProvider();
        const pending = translate(req("r"));
        await held.answered;
        client.context.beginShutdown();
        const ended = await pending;
        expect(ended.status).toBe(503);
        expect(ended.body).toEqual({ error: "The server is shutting down" });
        expect(ended.headers.get("retry-after")).toBe("5");
        expect(runner().runningCount()).toBe(0);
        expect(runner().workingCount()).toBe(1);
        expect(await translate(req("u"))).toMatchObject({
            status: 503,
            body: { error: "The server is shutting down" },
        });
        // The runner's drain is bounded by a 5 s timer: hold that timer, so only the work settling ends it.
        const target = runner();
        const drain = target.drain;
        let drainCapped = false;
        let drained = false;
        vi.spyOn(target, "drain").mockImplementation(() => {
            const realSetTimeout = globalThis.setTimeout;
            const timers = vi.spyOn(globalThis, "setTimeout").mockImplementation((() => {
                drainCapped = true;
                return realSetTimeout(() => {}, 0);
            }) as unknown as typeof setTimeout);
            try {
                const draining = drain.call(target);
                void draining.then(() => (drained = true));
                return draining;
            } finally {
                timers.mockRestore();
            }
        });
        const disposing = client.context.dispose();
        expect(drainCapped).toBe(true);
        await turns();
        // Dispose waits for the work of the ended run, still held.
        expect(drained).toBe(false);
        held.release();
        await disposing;
        expect(drained).toBe(true);
        expect(runner().workingCount()).toBe(0);
    });

    it("stores a buffered Claude translation with Claude Batching enabled", async () => {
        await seed();
        const profiles = await single("modelProfiles");
        profiles.data[0].modelId = "claude-sonnet-4-5-20250929";
        await write("modelProfiles", profiles.data);
        await patch("providers", { claudeBatching: true });
        const provider = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
            if (String(url).endsWith("/batches")) return Response.json({ id: "batch" });
            return Response.json({ content: [{ type: "text", text: "translated" }] });
        });
        try {
            const result = await translate(req("r"));
            expect(result.status, JSON.stringify(result.body)).toBe(200);
            expect((await message("r")).translation?.text).toBe("translated");
            expect(provider.mock.calls.map(([url]) => String(url))).toEqual(["https://api.anthropic.com/v1/messages"]);
        } finally {
            provider.mockRestore();
        }
    });

    const proxyProfile = {
        modelId: "reverse_proxy",
        forceReplaceUrl: "https://provider.test/v1/chat/completions",
        customProxyRequestModel: "mock-model",
        customAPIFormat: 0,
    };

    async function translateWithOfflineProvider() {
        const provider = vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("translation provider offline"));
        try {
            const result = await translate(req("r"));
            const requests = provider.mock.calls.map(([url, init]) => [init?.method, String(url)]);
            expect(requests).toEqual([["POST", proxyProfile.forceReplaceUrl]]);
            return result;
        } finally {
            provider.mockRestore();
        }
    }

    it("answers 502 with the request layer's failure text when the provider request fails", async () => {
        await seed();
        const profiles = await single("modelProfiles");
        profiles.data[0] = { ...profiles.data[0], ...proxyProfile };
        await write("modelProfiles", profiles.data);
        const failed = await translateWithOfflineProvider();
        expect(failed.status, JSON.stringify(failed.body)).toBe(502);
        expect(failed.body.error).toMatch(/translation provider offline/);
        expect((await message("r")).translation).toBeUndefined();
        expect(runner().runningCount()).toBe(0);
    });

    it("answers 502 with the setting to raise when the output limit cut the translation off, and stores only a finished one", async () => {
        await seed();
        const profiles = await single("modelProfiles");
        profiles.data[0] = { ...profiles.data[0], ...proxyProfile };
        await write("modelProfiles", profiles.data);
        let finish_reason = "length";
        const provider = vi
            .spyOn(globalThis, "fetch")
            .mockImplementation(async () =>
                Response.json({ choices: [{ message: { role: "assistant", content: "Half a sen" }, finish_reason }] }),
            );
        try {
            expect(await translate(req("r"))).toMatchObject({
                status: 502,
                body: {
                    error: 'The translation was cut off at the output limit, so it was not saved. Raise "Translation Response Size" of the step "Step 1" in the translator preset.',
                },
            });
            // Nothing is asked for a second time, also not by a follow that comes after the run's end.
            expect(await translate(req("r", { follow: true }))).toMatchObject({ status: 502 });
            expect(provider).toHaveBeenCalledTimes(1);
            expect((await message("r")).translation).toBeUndefined();

            finish_reason = "stop";
            expect(await translate(req("r"))).toMatchObject({ status: 200, body: { outcome: "applied" } });
            expect((await message("r")).translation?.text).toBe("Half a sen");
        } finally {
            provider.mockRestore();
        }
    });

    it.each(["headers", "body"])(
        "aborts a dispatched provider fetch waiting for response %s at the translation deadline and allows a retry",
        async (stage) => {
            await seed();
            const profiles = await single("modelProfiles");
            profiles.data[0] = { ...profiles.data[0], ...proxyProfile };
            await write("modelProfiles", profiles.data);

            const entered = deferred<AbortSignal>();
            const release = deferred<void>();
            const aborted = vi.fn();
            const answer = { choices: [{ message: { role: "assistant", content: "translated" } }] };
            const waitForReply = async (signal: AbortSignal) => {
                signal.throwIfAborted();
                const stopped = deferred<never>();
                const onAbort = () => {
                    aborted();
                    stopped.reject(signal.reason);
                };
                signal.addEventListener("abort", onAbort, { once: true });
                entered.resolve(signal);
                try {
                    await Promise.race([release.promise, stopped.promise]);
                } finally {
                    signal.removeEventListener("abort", onAbort);
                }
            };
            let hold = true;
            const provider = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
                expect(String(input)).toBe(proxyProfile.forceReplaceUrl);
                if (!hold) return Response.json(answer);
                const signal = init!.signal!;
                if (stage === "headers") {
                    await waitForReply(signal);
                    return Response.json(answer);
                }
                const body = new ReadableStream<Uint8Array>(
                    {
                        async pull(controller) {
                            await waitForReply(signal);
                            controller.enqueue(new TextEncoder().encode(JSON.stringify(answer)));
                            controller.close();
                        },
                    },
                    { highWaterMark: 0 },
                );
                return new Response(body, { headers: { "content-type": "application/json" } });
            });
            vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
            const first = translate(req("r"));
            try {
                const signal = await Promise.race([
                    entered.promise,
                    first.then(({ status, body }) => {
                        throw new Error(
                            `Translation ended before the provider hold: HTTP ${status} ${JSON.stringify(body)}`,
                        );
                    }),
                ]);
                expect(signal.aborted).toBe(false);
                expect(runner().workingCount()).toBe(1);
                await vi.advanceTimersByTimeAsync(TRANSLATION_DEADLINE_MS);
                expect(await first).toMatchObject({ status: 504, body: { error: "The translation took too long" } });
                expect(aborted).toHaveBeenCalledOnce();
                await runner().drain();
                expect(runner().workingCount()).toBe(0);
                expect((await message("r")).translation).toBeUndefined();

                hold = false;
                expect(await translate(req("r"))).toMatchObject({
                    status: 200,
                    body: { outcome: "applied", translation: { text: "translated" } },
                });
                expect(runner().workingCount()).toBe(0);
            } finally {
                release.resolve();
                provider.mockRestore();
                vi.useRealTimers();
            }
        },
    );

    it("reports offline and missing step profiles without saving and succeeds on the inherited Echo slot", async () => {
        await seed();
        const profiles = await single("modelProfiles");
        await write("modelProfiles", [
            ...profiles.data,
            { ...profiles.data[0], ...proxyProfile, id: "offline", name: "Offline" },
        ]);
        const stepsOn = (model: { mode: "inherit" } | { mode: "profile"; profileId: string }) =>
            createTranslatorPreset("Steps", {
                id: "steps",
                steps: [{ prompt: "First {{slot::content}}" }, { prompt: "Second {{slot::prev}}", model }],
            });
        const usePreset = (model: Parameters<typeof stepsOn>[0]) =>
            patch("translatorPresets", { items: [stepsOn(model)], selectedId: "steps" });

        await usePreset({ mode: "profile", profileId: "offline" });
        const offline = await translateWithOfflineProvider();
        expect(offline.status, JSON.stringify(offline.body)).toBe(502);
        expect(offline.body.error).toMatch(/translation provider offline/);
        expect(offline.body.error).not.toContain("connection it names");
        expect((await message("r")).translation).toBeUndefined();

        await usePreset({ mode: "profile", profileId: "deleted-profile" });
        expect(await translate(req("r"))).toMatchObject({
            status: 502,
            body: { error: "Cannot send the request: the connection it names no longer exists." },
        });
        expect((await message("r")).translation).toBeUndefined();

        // The same steps on the translate slot (the Echo profile) answer: the profile was the difference.
        await usePreset({ mode: "inherit" });
        expect((await translate(req("r"))).body).toMatchObject({
            outcome: "applied",
            translation: { text: "pong", presetId: "steps" },
        });
        expect(runner().runningCount()).toBe(0);
    });

    it("DELETE cancels the run in flight: authentication, the ids, the epoch, the POST's 409 cancelled, nothing written, and false with no run", async () => {
        await seed();
        const cancel = (path = translateMessageCancelPath("c", "k", "r"), epoch?: string | null) =>
            client.request(path, { method: "DELETE" }, epoch);
        const denied = await client.request(translateMessageCancelPath("c", "k", "r"), {
            method: "DELETE",
            headers: { "risu-auth": await client.signer.jwt({ breakSignature: true }) },
        });
        expect(denied.status).toBe(400);
        expect(await denied.json()).toEqual({ error: "Invalid Signature" });
        const invalid = await cancel(translateMessageCancelPath("c", "k", "\u0001"));
        expect(invalid.status).toBe(400);
        expect(await invalid.json()).toEqual({ error: "characterId, chatId and messageId must be ids" });

        const held = holdProvider();
        const translating = translate(req("r"));
        await held.answered;
        expect(runner().runningCount()).toBe(1);
        const stale = await cancel(undefined, "stale");
        expect(stale.status).toBe(412);
        expect(await stale.json()).toEqual({ error: "EpochMismatch", epoch: client.epoch });
        expect((await cancel(undefined, null)).status).toBe(412);
        expect(runner().runningCount()).toBe(1);

        const cancelled = await cancel();
        expect(cancelled.status).toBe(200);
        expect(cancelled.headers.get("cache-control")).toBe("no-store");
        expect(await cancelled.json()).toEqual({ cancelled: true });
        expect(await translating).toMatchObject({ status: 409, body: { error: "cancelled" } });
        held.release();
        await turns();
        expect((await message("r")).translation).toBeUndefined();
        expect(await (await cancel()).json()).toEqual({ cancelled: false });
    });

    it("a run outlives its HTTP request: the tab's disconnect does not end it, and the translation lands", async () => {
        await seed();
        const held = holdProvider();
        // The server's side of the translate request: its signal aborts when the tab's socket closes.
        let disconnected!: () => void;
        const serverSawDisconnect = new Promise<void>((resolve) => (disconnected = resolve));
        const node = serve({
            fetch: (request, env) => {
                if (new URL(request.url).pathname === TRANSLATE) {
                    request.signal.addEventListener("abort", () => disconnected(), { once: true });
                }
                return client.app.fetch(request, env);
            },
            port: 0,
            hostname: "127.0.0.1",
        }) as http.Server;
        await new Promise<void>((resolve) => node.once("listening", () => resolve()));
        allowListenerOrigin(node);
        try {
            const { port } = node.address() as { port: number };
            const controller = new AbortController();
            const request = fetch(`http://127.0.0.1:${port}${TRANSLATE}`, {
                method: "POST",
                headers: await client.headers({ "content-type": "application/json" }),
                body: JSON.stringify(req("r")),
                signal: controller.signal,
            });
            await held.answered;
            controller.abort();
            await expect(request).rejects.toThrow();
            await serverSawDisconnect;
            await turns();
            expect(runner().runningCount()).toBe(1);
            held.release();
            await waitFor(() => runner().runningCount() === 0);
            expect((await message("r")).translation).toMatchObject({ text: "pong", targetLanguage: "ko" });
        } finally {
            node.closeAllConnections();
            await new Promise((resolve) => node.close(resolve));
        }
    });
});
