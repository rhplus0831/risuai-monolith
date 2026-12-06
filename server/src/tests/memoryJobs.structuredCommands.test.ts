// @vitest-environment node
import { createHash } from "node:crypto";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { createResourceStore } from "../data/resourceStore.ts";
import { createKindRegistry, DEFAULT_RESOURCE_KINDS } from "../data/kinds.ts";
import { messageSourceHash } from "../data/memoryStore.ts";
import type { Message } from "../../../shared/database.ts";
import { readRecordSet, rebuildSeed } from "../prompt/memory/structured/rebuild.ts";
import { memoryRecords, writeMemory } from "./memoryFixtures.ts";
import {
    analysis,
    api,
    batch,
    currentJobId,
    epoch,
    installChatMemoryConnection,
    installReceiptPlugin,
    job,
    mains,
    patchCharacter,
    patchHypaV3,
    patchPreset,
    patchSettings,
    personaId,
    pluginHooks,
    profileId,
    questions,
    readChat,
    registerMemoryJobsHooks,
    requestTrigger,
    rootDir,
    seedCharacter,
    setChatMeta,
    setupStructuredMemoryJobs,
    single,
    state,
    summaries,
    upstream,
} from "./memoryJobsHarness.ts";

registerMemoryJobsHooks();

describe("structured memory job hand-offs", () => {
    const { fake, messages } = setupStructuredMemoryJobs();

    describe("recording receipts and commands", () => {
        beforeAll(installReceiptPlugin);
        beforeEach(() => vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] }));
        afterEach(async () => {
            vi.useRealTimers();
            await patchPreset("modelPresets", { seperateModelsForAxModels: false, auxSlots: {} });
        });
        const pluginSlot = (enabled: boolean) =>
            patchPreset("modelPresets", {
                seperateModelsForAxModels: enabled,
                auxSlots: enabled ? { memory: { profileId: "receipt-plugin" } } : {},
            });

        const testStore = () =>
            createResourceStore({
                file: path.join(rootDir, "save", "data", "resources.sqlite"),
                kinds: createKindRegistry(DEFAULT_RESOURCE_KINDS),
            });
        const testJob = (chaId: string) =>
            job("command", chaId, { mode: "manual" }, { command: { type: "memoryTest" } });

        const pendingFlush = async () => {
            const chaId = await seedCharacter({ messages });
            const store = testStore();
            onTestFinished(() => store.close());
            const rawPage = memoryRecords(["harbor"], "Harbor").pages[0];
            const page = {
                ...rawPage,
                sections: rawPage.sections.map((section) => ({ ...section, heading: "currentState" })),
            };
            const event = {
                ...memoryRecords(["arrival"], "The crew arrived.").events[0],
                sources: messages.slice(0, 2).map((message, index) => ({
                    messageId: message.chatId,
                    index,
                    hash: messageSourceHash(message as Message),
                })),
                pendingPatch: { targets: [{ pageId: page.id, reason: "Arrival" }] },
            };
            writeMemory(store, chaId, "k", { pages: [page], events: [event] });
            return { chaId, store, page, event };
        };
        const flushJob = (chaId: string) =>
            job("command", chaId, { mode: "manual" }, { command: { type: "memoryFlush" }, hooks: pluginHooks });

        it("returns a flush result in done after writing the pages and settled events on the writer lease", async () => {
            const { chaId, store, page, event } = await pendingFlush();
            const before = await readChat(chaId);
            const source = store.readChatSource(chaId, "k");
            state.summaries = [
                JSON.stringify({
                    patches: [{ pageId: page.id, heading: "currentState", op: "upsert", body: "The gate opened." }],
                }),
            ];
            state.embedMode = "leak";
            const result = await flushJob(chaId);
            expect(result.terminal).toMatchObject({
                type: "done",
                revision: before.revision,
                result: {
                    kind: "memoryFlush",
                    events: [event.id],
                    pages: [{ pageId: page.id, sections: [expect.objectContaining({ heading: "currentState" })] }],
                    refused: [],
                    warnings: [],
                },
            });
            const answer =
                result.terminal?.type === "done"
                    ? (result.terminal.result as { inputTokens: number; outputTokens: number })
                    : undefined;
            expect(answer?.inputTokens).toBeGreaterThan(0);
            expect(answer?.outputTokens).toBeGreaterThan(0);
            expect(store.memory.readRecord(chaId, "k", "events", event.id)!.data).not.toHaveProperty("pendingPatch");
            expect(store.memory.readRecord(chaId, "k", "pages", page.id)!.data.sections).toEqual([
                expect.objectContaining({ body: "The gate opened.", provenance: [event.id], sources: event.sources }),
            ]);
            const rows = store.memory.readContents(chaId, "k")!.runs;
            expect(rows).toMatchObject([{ kind: "flush", result: "recorded" }]);
            expect(store.memory.readRecord(chaId, "k", "runs", rows[0].id)!.data).toMatchObject({
                kind: "flush",
                trigger: "manual",
                receipt: { pages: [{ pageId: page.id }] },
                subject: { events: 1, pages: 1, eventTitles: [event.title] },
            });
            expect(store.readChatSource(chaId, "k")).toEqual(source);
            expect(summaries()).toHaveLength(1);
            expect(fake.leases).toEqual([{ chatRef: { chaId, chatId: "k" }, ownerId: currentJobId, released: true }]);
        });

        it("returns the committed flush result when the chat changes during warming", async () => {
            const { chaId, store, page, event } = await pendingFlush();
            let resolveArrived!: () => void;
            let resolveRelease!: () => void;
            const arrived = new Promise<void>((resolve) => {
                resolveArrived = resolve;
            });
            const release = new Promise<void>((resolve) => {
                resolveRelease = resolve;
            });
            onTestFinished(resolveRelease);
            state.holdEmbedding = () => {
                resolveArrived();
                return release;
            };
            state.summaries = [
                JSON.stringify({
                    patches: [
                        { pageId: page.id, heading: "currentState", op: "upsert", body: "The gate has been repaired." },
                    ],
                }),
            ];
            const finished = flushJob(chaId);
            await Promise.race([
                arrived,
                finished.then(() => {
                    throw new Error("Flush ended before warming");
                }),
            ]);
            expect(store.memory.readRecord(chaId, "k", "events", event.id)?.data.pendingPatch).toBeUndefined();
            expect(store.memory.readRecord(chaId, "k", "pages", page.id)?.data.sections).toMatchObject([
                { body: "The gate has been repaired." },
            ]);
            const chat = await readChat(chaId);
            const replaced = await batch({
                chats: [
                    {
                        characterId: chaId,
                        chatId: "k",
                        baseRevision: chat.revision,
                        ops: [{ op: "replace", chat: { ...chat.data, note: "Replaced during warming" } }],
                    },
                ],
            });
            expect(replaced.status).toBe(200);
            resolveRelease();
            const { terminal } = await finished;
            expect(terminal).toMatchObject({
                type: "done",
                result: {
                    kind: "memoryFlush",
                    events: [event.id],
                    pages: [{ pageId: page.id, sections: [expect.objectContaining({ heading: "currentState" })] }],
                },
            });
        });

        it.each(["patch", "compact"] as const)(
            "refuses a flush with a Plugin %s stage before making a call",
            async (stage) => {
                const { chaId, store } = await pendingFlush();
                await patchHypaV3({ structured: { stageProfiles: { [stage]: "receipt-plugin" } } });
                const before = readRecordSet(store.memory, chaId, "k");
                const result = await flushJob(chaId);
                expect(result.terminal).toMatchObject({
                    type: "error",
                    message: expect.stringMatching(/plugin model/i),
                });
                expect(upstream).toEqual([]);
                expect(fake.leases).toEqual([]);
                expect(readRecordSet(store.memory, chaId, "k")).toEqual(before);
            },
        );

        it("refuses a flush write when the stored memory algorithm changes during its call", async () => {
            const { chaId, store, page } = await pendingFlush();
            const before = readRecordSet(store.memory, chaId, "k");
            const revision = store.memory.readContents(chaId, "k")!.revision;
            let entered!: () => void;
            const arrived = new Promise<void>((resolve) => {
                entered = resolve;
            });
            let release!: () => void;
            const held = new Promise<void>((resolve) => {
                release = resolve;
            });
            onTestFinished(release);
            state.holdSummary = async () => {
                entered();
                await held;
            };
            state.summaries = [
                JSON.stringify({
                    patches: [{ pageId: page.id, heading: "currentState", op: "upsert", body: "Must not land." }],
                }),
            ];
            const finished = flushJob(chaId);
            await Promise.race([
                arrived,
                finished.then(() => {
                    throw new Error("Flush ended before the provider call");
                }),
            ]);
            await patchSettings({ memoryAlgorithmType: "none" });
            release();
            const result = await finished;
            expect(result.terminal).toMatchObject({ type: "error" });
            expect(store.memory.readContents(chaId, "k")!.revision).toBe(revision);
            expect(readRecordSet(store.memory, chaId, "k")).toEqual(before);
            expect(fake.leases).toEqual([{ chatRef: { chaId, chatId: "k" }, ownerId: currentJobId, released: true }]);
        });

        it("returns the patch error when a rebuild prevents appending its failed flush", async () => {
            const { chaId, store } = await pendingFlush();
            const before = readRecordSet(store.memory, chaId, "k");
            let entered!: () => void;
            const arrived = new Promise<void>((resolve) => {
                entered = resolve;
            });
            let release!: () => void;
            const held = new Promise<void>((resolve) => {
                release = resolve;
            });
            onTestFinished(release);
            state.holdSummary = async () => {
                entered();
                await held;
            };
            state.summaries = ['{"other":[]}'];
            const finished = flushJob(chaId);
            await Promise.race([
                arrived,
                finished.then(() => {
                    throw new Error("Flush ended before the provider call");
                }),
            ]);
            store.memory.rebuild.begin(chaId, "k", { epoch: store.epoch(), mode: "rebuild", plan: [["u1", "a1"]] }, {});
            release();

            const { terminal } = await finished;
            expect(terminal).toMatchObject({
                type: "error",
                stage: "request",
                message: expect.stringMatching(/patch/i),
            });
            const after = readRecordSet(store.memory, chaId, "k")!;
            expect(after).toEqual(before);
            expect(after.contents.runs).toEqual([]);
        });

        const compactPage = async () => {
            const chaId = await seedCharacter({
                messages,
                extra: { structuredMemoryInstructions: "Preserve harbor names." },
            });
            const store = testStore();
            onTestFinished(() => store.close());
            const page = memoryRecords(["harbor"], "The harbor gate is closed. The gate remains closed. 😀").pages[0];
            return { chaId, store, page };
        };
        const compactJob = (chaId: string, allowUserCorrected?: boolean) =>
            job(
                "command",
                chaId,
                { mode: "manual" },
                {
                    command: {
                        type: "memoryCompactPreview",
                        pageId: "harbor",
                        heading: "Gate",
                        ...(allowUserCorrected === undefined ? {} : { allowUserCorrected }),
                    },
                },
            );

        it.each([false, true])(
            "previews a shorter section read-only with the compact profile and one logged run (corrected=%s)",
            async (corrected) => {
                await installChatMemoryConnection();
                await patchHypaV3({
                    structured: { instructions: "Keep dates intact.", stageProfiles: { compact: "chat-memory" } },
                });
                const { chaId, store, page } = await compactPage();
                if (corrected) page.sections[0].userCorrected = true;
                const revision = writeMemory(store, chaId, "k", { pages: [page] });
                const beforeChat = await readChat(chaId);
                const before = store.memory.readRecord(chaId, "k", "pages", page.id);
                const body = "The harbor gate is closed. 😀";
                state.summaries = [JSON.stringify({ body })];
                const { terminal } = await compactJob(chaId, corrected ? true : undefined);
                const expected = {
                    kind: "memoryCompactPreview",
                    pageId: page.id,
                    heading: "Gate",
                    revision,
                    fromHash: createHash("sha256").update(page.sections[0].body).digest("hex"),
                    fromChars: page.sections[0].body.length,
                    body,
                    bodyChars: body.length,
                };
                expect(terminal).toMatchObject({ type: "done", revision: beforeChat.revision });
                expect(terminal?.type === "done" && terminal.result).toEqual(expected);
                expect(store.memory.readRecord(chaId, "k", "pages", page.id)).toEqual(before);
                expect(await readChat(chaId)).toEqual(beforeChat);
                expect(summaries()).toHaveLength(1);
                expect(summaries()[0].body.model).toBe("chat-memory-model");
                const prompt = summaries()[0]
                    .body.messages.map((m: { content: string }) => m.content)
                    .join("\n");
                for (const text of [
                    "Preserve harbor names.",
                    "Keep dates intact.",
                    page.title,
                    "Gate",
                    page.sections[0].body,
                ]) {
                    expect(prompt).toContain(text);
                }
                const log = (await api(`/api/memory/structured/${chaId}/k/runs?view=summary`)).body;
                expect(log.revision).toBe(revision);
                expect(log.runs).toHaveLength(1);
                expect(log.runs[0]).toMatchObject({
                    kind: "compact",
                    trigger: "manual",
                    result: "recorded",
                    subject: {
                        kind: "compact",
                        pageId: page.id,
                        title: page.title,
                        heading: "Gate",
                        fromChars: expected.fromChars,
                        bodyChars: body.length,
                    },
                    usage: { stages: [{ stage: "compact", calls: 1 }] },
                });
                expect(log.summary.byKind.compact).toEqual({
                    runs: 1,
                    inputTokens: log.runs[0].inputTokens,
                    outputTokens: log.runs[0].outputTokens,
                });
                expect(log.summary.byKind.record).toBeUndefined();
            },
        );

        it.each([
            "missing page",
            "trashed",
            "scene",
            "missing section",
            "blank",
            "locked",
            "disputed",
            "userCorrected",
        ] as const)("refuses a compact preview for %s before calling the model or writing memory", async (reason) => {
            const { chaId, store, page } = await compactPage();
            if (reason === "trashed") page.trashedAt = 1;
            if (reason === "scene") page.type = "scene";
            if (reason === "missing section") page.sections = [];
            if (reason === "blank") page.sections[0].body = " \n\t";
            if (reason === "locked" || reason === "disputed" || reason === "userCorrected")
                page.sections[0][reason] = true;
            if (reason !== "missing page") writeMemory(store, chaId, "k", { pages: [page] });
            const before = readRecordSet(store.memory, chaId, "k");
            state.summaries = [JSON.stringify({ body: "Closed." })];
            const { terminal } = await compactJob(chaId);
            const refusal = {
                "missing page": /page.*exist/i,
                trashed: /restore.*page/i,
                scene: /scene/i,
                "missing section": /no such section/i,
                blank: /no text/i,
                locked: /unlock/i,
                disputed: /disputed/i,
                userCorrected: /confirm/i,
            }[reason];
            expect(terminal).toMatchObject({ type: "error", message: expect.stringMatching(refusal) });
            expect(upstream).toEqual([]);
            expect(readRecordSet(store.memory, chaId, "k")).toEqual(before);
        });

        it.each(["equal", "longer", "blank", "unreadable"] as const)(
            "settles one compact run without changing the page for a %s answer",
            async (answer) => {
                const { chaId, store, page } = await compactPage();
                const revision = writeMemory(store, chaId, "k", { pages: [page] });
                const original = page.sections[0].body;
                state.summaries = [
                    answer === "unreadable"
                        ? "not JSON"
                        : JSON.stringify({
                              body:
                                  answer === "blank" ? " \n" : original + (answer === "longer" ? " More detail." : ""),
                          }),
                ];
                const { terminal } = await compactJob(chaId);
                const failed = answer === "blank" || answer === "unreadable";
                if (failed) expect(terminal).toMatchObject({ type: "error" });
                else {
                    expect(terminal?.type === "done" && terminal.result).toEqual({
                        kind: "memoryCompactPreview",
                        pageId: page.id,
                        heading: "Gate",
                        revision,
                        fromHash: createHash("sha256").update(original).digest("hex"),
                        fromChars: original.length,
                        outcome: "notSmaller",
                    });
                }
                expect(summaries()).toHaveLength(1);
                expect(store.memory.readRecord(chaId, "k", "pages", page.id)).toEqual({ revision, data: page });
                const log = (await api(`/api/memory/structured/${chaId}/k/runs`)).body;
                expect(log.runs).toHaveLength(1);
                expect(log.runs[0]).toMatchObject({
                    kind: "compact",
                    result: failed ? "failed" : "recorded",
                    subject: {
                        kind: "compact",
                        pageId: page.id,
                        title: page.title,
                        heading: "Gate",
                        fromChars: original.length,
                    },
                    usage: { stages: [{ stage: "compact", calls: 1, ...(failed ? { status: "failed" } : {}) }] },
                });
                expect(log.runs[0].subject).not.toHaveProperty("bodyChars");
            },
        );

        it("delivers the thread review and logs its verdicts at the same memory revision", async () => {
            const chaId = await seedCharacter({ messages });
            const store = testStore();
            onTestFinished(() => store.close());
            const revision = writeMemory(store, chaId, "k", memoryRecords(["promise"]));
            const beforeChat = await readChat(chaId);
            const beforeMemory = readRecordSet(store.memory, chaId, "k");
            const result = { reviews: [{ threadId: "promise", verdict: "done", reason: "The letter arrived." }] };
            state.summaries = [JSON.stringify(result)];
            const reviewed = await job(
                "command",
                chaId,
                { mode: "manual" },
                {
                    command: { type: "memoryThreadReview", threadIds: ["promise"] },
                },
            );
            expect(reviewed.terminal).toMatchObject({ type: "done", revision: beforeChat.revision });
            expect(reviewed.terminal?.type === "done" && reviewed.terminal.result).toEqual(result);
            expect(summaries()).toHaveLength(1);
            expect(await readChat(chaId)).toEqual(beforeChat);
            const afterMemory = readRecordSet(store.memory, chaId, "k")!;
            expect({
                ...afterMemory,
                contents: { ...afterMemory.contents, runs: beforeMemory!.contents.runs },
            }).toEqual(beforeMemory);
            const log = await api(`/api/memory/structured/${chaId}/k/runs`);
            expect(log.body).toMatchObject({
                revision,
                total: 2,
                runs: [
                    {
                        kind: "threadReview",
                        trigger: "manual",
                        result: "recorded",
                        subject: { threads: 1, verdicts: { done: 1, cancelled: 0, keep: 0 } },
                    },
                    { id: "promise" },
                ],
            });
        });

        it("reports the made chapter in done and remakes it with the same frame under fine-tuning", async () => {
            const settings = { eventsPerGroup: 3, instructions: "Keep harbor names.", language: "English" };
            await patchHypaV3({ structured: settings });
            const chaId = await seedCharacter({ count: 16 });
            await setChatMeta(chaId, { structuredMemoryLanguage: "Korean" });
            const store = testStore();
            onTestFinished(() => store.close());
            const messages = store.readChatSource(chaId, "k").data!.message;
            const events = memoryRecords(messages.map((_, i) => `e${i}`)).events.map((event, i) => ({
                ...event,
                sources: [{ messageId: messages[i].chatId!, index: i, hash: messageSourceHash(messages[i]) }],
            }));
            const revision = writeMemory(store, chaId, "k", { events });
            const first = { title: "Crossing", synopsis: "Mira found the ferry." };
            const second = { title: "The ferry", synopsis: "Mira reached the landing." };
            state.summaries = [JSON.stringify(first), JSON.stringify(second)];
            const command = (fields: Record<string, unknown>) =>
                job("command", chaId, { mode: "manual" }, { command: { type: "memoryChapters", ...fields } });
            const made = await command({ limit: 1 });
            expect(made.terminal).toMatchObject({
                type: "done",
                result: { kind: "memoryChapters", made: 1, failed: 0, left: 1 },
            });
            const route = `/api/memory/structured/${chaId}/k/chapters`;
            const saved = (await api(route)).body;
            expect(saved).toMatchObject({
                revision,
                chapters: [{ ...first, events: [{ id: "e0" }, { id: "e1" }, { id: "e2" }] }],
            });

            await patchHypaV3({
                structured: {
                    ...settings,
                    fineTuning: true,
                    analysisPrompt: "Custom analysis frame",
                    patchPrompt: "Custom patch frame",
                },
            });
            const remade = await command({ remake: saved.chapters[0].id });
            expect(remade.terminal).toMatchObject({
                type: "done",
                result: { kind: "memoryChapters", remade: "replaced" },
            });
            const updated = (await api(route)).body;
            expect(updated).toMatchObject({ revision, chapters: [{ ...second, events: saved.chapters[0].events }] });
            expect(updated.chapters[0].id).not.toBe(saved.chapters[0].id);
            const prompts = summaries().map(({ body }) => body.messages);
            expect(prompts).toHaveLength(2);
            expect(JSON.stringify(prompts[0])).toContain("Korean");
            expect(JSON.stringify(prompts[0])).toContain(settings.instructions);
            expect(prompts[1]).toEqual(prompts[0]);
            const log = await api(`/api/memory/structured/${chaId}/k/runs`);
            expect(log.body).toMatchObject({
                revision,
                total: 2,
                runs: [
                    {
                        kind: "chapter",
                        trigger: "manual",
                        result: "recorded",
                        subject: { title: second.title, events: 3, remake: true },
                    },
                    {
                        kind: "chapter",
                        trigger: "manual",
                        result: "recorded",
                        subject: { title: first.title, events: 3 },
                    },
                ],
            });
        });

        it.each([
            ["queued writer", /writer is working/i],
            ["running writer", /writer is working/i],
            ["plugin memory model", /plugin model/i],
            ["request trigger", /request trigger/i],
            ["memory off", /memory is turned off/i],
        ] as const)("refuses the chapter command for %s", async (reason, message) => {
            const chaId = await seedCharacter({
                messages,
                extra: reason === "request trigger" ? { lowLevelAccess: true, triggerscript: [requestTrigger] } : {},
            });
            if (reason === "queued writer" || reason === "running writer") {
                fake.setStatus({
                    kind: "structuredMemory",
                    taskId: "writer",
                    state: reason === "queued writer" ? "queued" : "running",
                    done: 0,
                    total: 1,
                });
            }
            if (reason === "plugin memory model") await pluginSlot(true);
            if (reason === "memory off") await setChatMeta(chaId, { memoryEnabled: false });
            const result = await job(
                "command",
                chaId,
                { mode: "manual" },
                { command: { type: "memoryChapters", limit: 1 }, hooks: pluginHooks },
            );
            expect(result.terminal).toMatchObject({ type: "error", message: expect.stringMatching(message) });
            expect(upstream).toHaveLength(0);
        });

        it("re-records a greeting through the job without a message id or eligible user and expands plain-text names", async () => {
            const storedText = "{{char}} greets {{user}}.";
            const held = [
                { chatId: "ignored-user", role: "user", data: "Disabled question", disabled: true },
                { chatId: "reply", role: "char", data: "Unconfirmed reply" },
                { chatId: "later", role: "char", data: "Later unconfirmed reply" },
            ];
            // A request trigger selects the real job writer instead of the detached task service.
            const chaId = await seedCharacter({
                messages: held,
                extra: { firstMessage: storedText, lowLevelAccess: true, triggerscript: [requestTrigger] },
            });
            const store = testStore();
            try {
                const greeting = {
                    fmIndex: -1,
                    hash: `v3:${createHash("sha256")
                        .update(JSON.stringify(["greeting", storedText]))
                        .digest("hex")}`,
                };
                writeMemory(store, chaId, "k", {
                    events: [
                        {
                            ...memoryRecords(["old"]).events[0],
                            sources: [{ messageId: "removed-reply", index: 0, hash: "v3:removed" }],
                            greeting: { fmIndex: 0, hash: "v3:old" },
                            rerecord: true,
                        },
                    ],
                });
                state.summaries = [analysis(0)];
                const result = await job("command", chaId, { mode: "manual" }, { command: { type: "memoryRecord" } });
                expect(result.terminal).toMatchObject({ type: "done", result: { memoryRecord: "completed" } });
                expect(summaries()).toHaveLength(1);
                const persona = (await single("personas")).data.find(
                    (entry: { id: string }) => entry.id === personaId,
                ).name;
                const prompt = summaries()[0]
                    .body.messages.map((message: { content: string }) => message.content)
                    .join("\n");
                expect(prompt).toContain(`[greeting] Mira:\n[s1] Mira greets ${persona}.`);
                expect(prompt).not.toContain("Unconfirmed reply");
                const contents = store.memory.readContents(chaId, "k")!;
                const events = contents.events.map(({ id }) => store.memory.readRecord(chaId, "k", "events", id)!.data);
                expect(events.every((event) => !event.rerecord)).toBe(true);
                expect(events.filter(({ status }) => status === "active")).toEqual([
                    expect.objectContaining({ greeting, sources: [], summary: "Cara promises to return." }),
                ]);
                const run = store.memory.readRecord(chaId, "k", "runs", contents.runs.at(-1)!.id)!.data;
                expect(run).toMatchObject({ greeting, window: [], result: "recorded", receipt: { state: "recorded" } });
                expect((await readChat(chaId)).data.message).toEqual(held);
            } finally {
                store.close();
            }
        });

        it("asks for fresh analysis in a writer test run even when a failed patch run can be reused", async () => {
            await patchHypaV3({ structured: { cadence: "everyTurn", patchBatchEvents: 1 } });
            // The trigger selects the real writer over this harness's fake service; memoryTest requires its removal.
            const chaId = await seedCharacter({
                messages: messages.slice(0, 3),
                extra: {
                    lowLevelAccess: true,
                    triggerscript: [
                        {
                            ...requestTrigger,
                            effect: [
                                {
                                    type: "v2SetVar",
                                    indent: 0,
                                    var: "seen",
                                    operator: "=",
                                    value: "1",
                                    valueType: "value",
                                },
                            ],
                        },
                    ],
                },
            });
            const store = testStore();
            onTestFinished(() => store.close());
            const rawPage = memoryRecords(["harbor"], "Harbor").pages[0];
            const page = {
                ...rawPage,
                sections: rawPage.sections.map((section) => ({ ...section, heading: "currentState" })),
            };
            writeMemory(store, chaId, "k", { pages: [page] });
            state.summaries = [
                JSON.stringify({
                    ...JSON.parse(analysis(0)),
                    pageCandidates: [{ targetId: page.id, reason: "Arrival", confidence: 1 }],
                }),
                '{"wrong": []}',
            ];
            const failed = await job(
                "command",
                chaId,
                { mode: "manual" },
                { command: { type: "memoryRecord", messageId: "a1" } },
            );
            expect(failed.terminal).toMatchObject({ type: "error" });
            const contents = store.memory.readContents(chaId, "k")!;
            const run = store.memory.readRecord(chaId, "k", "runs", contents.runs.at(-1)!.id)!.data;
            expect(run).toMatchObject({
                result: "failed",
                analysis: { event: { summary: "Cara promises to return." } },
                receipt: { reason: "patchFailed" },
            });
            expect(summaries()).toHaveLength(2);
            await patchCharacter(chaId, { triggerscript: [] });
            const beforeChat = await readChat(chaId);
            const beforeMemory = readRecordSet(store.memory, chaId, "k");
            state.summaries.push(analysis(1));
            const tested = await testJob(chaId);
            expect(tested.terminal).toMatchObject({
                type: "done",
                result: {
                    kind: "memoryTest",
                    outcome: "recorded",
                    messageIds: ["u1", "a1"],
                    analysis: { event: { summary: "Lightning destroys the harbor." } },
                    patchCalled: false,
                },
            });
            expect(summaries()).toHaveLength(3);
            expect(summaries()[2].body.messages).toEqual(summaries()[0].body.messages);
            expect(await readChat(chaId)).toEqual(beforeChat);
            expect(readRecordSet(store.memory, chaId, "k")).toEqual(beforeMemory);
        });

        it.each([1, 3])(
            "uses the configured connections and batch size %i for Record now",
            async (patchBatchEvents) => {
                await installChatMemoryConnection();
                await patchHypaV3({
                    structured: { cadence: "everyTurn", patchBatchEvents, stageProfiles: { patch: profileId } },
                });
                const chaId = await seedCharacter({
                    messages: messages.slice(0, 2),
                    extra: { lowLevelAccess: true, triggerscript: [requestTrigger] },
                });
                await setChatMeta(chaId, { memoryProfileId: "chat-memory" });
                const store = testStore();
                onTestFinished(() => store.close());
                const rawPage = memoryRecords(["harbor"], "Harbor").pages[0];
                const page = {
                    ...rawPage,
                    sections: rawPage.sections.map((section) => ({ ...section, heading: "currentState" })),
                };
                writeMemory(store, chaId, "k", { pages: [page] });
                state.summaries = [
                    JSON.stringify({
                        ...JSON.parse(analysis(0)),
                        pageCandidates: [{ targetId: page.id, reason: "Arrival", confidence: 1 }],
                    }),
                    '{"patches":[]}',
                ];
                const result = await job(
                    "command",
                    chaId,
                    { mode: "manual" },
                    { command: { type: "memoryRecord", messageId: "a1" } },
                );
                expect(result.terminal).toMatchObject({
                    type: "done",
                });
                const contents = store.memory.readContents(chaId, "k")!;
                const run = store.memory.readRecord(chaId, "k", "runs", contents.runs.at(-1)!.id)!.data;
                if (patchBatchEvents === 1) {
                    expect(summaries().map(({ body }) => body.model)).toEqual(["chat-memory-model", "m"]);
                    expect(run.receipt).not.toHaveProperty("patchDeferred");
                } else {
                    expect(summaries().map(({ body }) => body.model)).toEqual(["chat-memory-model"]);
                    expect(run.receipt).toMatchObject({ patchDeferred: true });
                    const event = store.memory.readRecord(chaId, "k", "events", contents.events[0].id)!.data;
                    expect(event.pendingPatch?.targets).toEqual([expect.objectContaining({ pageId: page.id })]);
                }
            },
        );

        it("uses the chat's named connection for the writer test run", async () => {
            await installChatMemoryConnection();
            const chaId = await seedCharacter({ messages: messages.slice(0, 3) });
            await setChatMeta(chaId, { memoryProfileId: "chat-memory" });
            state.summaries = [analysis(0)];
            const result = await testJob(chaId);
            expect(result.terminal).toMatchObject({
                type: "done",
                result: { kind: "memoryTest", outcome: "recorded" },
            });
            expect(summaries().map(({ body }) => body.model)).toEqual(["chat-memory-model"]);
            expect(mains()).toEqual([]);
        });

        it("uses the chat's named connection for Record now on a job with a request trigger", async () => {
            await installChatMemoryConnection();
            const chaId = await seedCharacter({
                messages: messages.slice(0, 2),
                extra: { lowLevelAccess: true, triggerscript: [requestTrigger] },
            });
            await setChatMeta(chaId, { memoryProfileId: "chat-memory" });
            state.summaries = [analysis(0)];
            const result = await job(
                "command",
                chaId,
                { mode: "manual" },
                { command: { type: "memoryRecord", messageId: "a1" } },
            );
            expect(result.terminal?.type, JSON.stringify(result.terminal)).toBe("done");
            expect(summaries().map(({ body }) => body.model)).toEqual(["chat-memory-model"]);
            const store = testStore();
            try {
                expect(store.memory.readContents(chaId, "k")!.runs).toEqual([
                    expect.objectContaining({ result: "recorded" }),
                ]);
            } finally {
                store.close();
            }
        });

        it("tests the newest window through an unanswered reply, returns validation and slot warnings, and saves nothing", async () => {
            await patchHypaV3({
                structured: {
                    cadence: "everyTurn",
                    fineTuning: true,
                    analysisPrompt:
                        "<|im_start|>user<|im_sep|>{{slot::messages}} {{slot::scene}} {{slot::typo}}<|im_end|>",
                    patchPrompt: "<|im_start|>user<|im_sep|>{{slot::cast}} {{slot::previous}}<|im_end|>",
                },
            });
            const chaId = await seedCharacter({ messages });
            const store = testStore();
            try {
                const records = memoryRecords(["last"], "Cara promises to return.");
                const window = messages.slice(2).map((message, index) => ({
                    messageId: message.chatId,
                    hash: messageSourceHash(message as Message),
                    index: index + 2,
                }));
                records.runs[0].window = window;
                records.events[0].sources = window;
                records.pages[0].sections[0].locked = true;
                writeMemory(store, chaId, "k", records);
                const beforeChat = await readChat(chaId);
                const beforeMemory = readRecordSet(store.memory, chaId, "k");
                const beforeRevision = store.memory.readContents(chaId, "k")!.revision;
                const draft = {
                    ...JSON.parse(analysis(0)),
                    keyLines: [{ speaker: "C", text: "Invented quotation" }],
                    openThreads: { add: [{ title: "A new promise", who: [] }], close: [], transitions: [] },
                    pageCandidates: [{ targetId: "last", reason: "New fact", confidence: 1 }],
                    scene: { place: "Harbor", time: "Dawn", state: "Waiting", participants: [] },
                };
                const patch = { pageId: "last", heading: "Gate", op: "upsert", body: "Overwrite locked facts" };
                state.summaries = [JSON.stringify(draft), JSON.stringify({ patches: [patch] })];
                const result = await testJob(chaId);
                expect(result.status).toBe(200);
                expect(result.terminal).toMatchObject({
                    type: "done",
                    result: {
                        kind: "memoryTest",
                        customPrompt: true,
                        outcome: "recorded",
                        messageIds: ["u2", "a2"],
                        patchCalled: true,
                        analysis: { event: { summary: "Cara promises to return." } },
                        patches: [patch],
                        unverified: [expect.objectContaining({ text: "Invented quotation" })],
                        warnings: [expect.objectContaining({ kind: "lockedSection" })],
                        slots: {
                            analysis: {
                                unquoted: ["format", "rules", "language", "cast", "threads", "facts", "previous"],
                                unknown: ["typo"],
                            },
                            patch: { unquoted: ["format", "rules", "language"], unknown: [] },
                        },
                    },
                });
                expect(summaries()).toHaveLength(2);
                expect(summaries()[0].body.messages[0].content).toContain("Second reply");
                expect(await readChat(chaId)).toEqual(beforeChat);
                expect(readRecordSet(store.memory, chaId, "k")).toEqual(beforeMemory);
                expect(store.memory.readContents(chaId, "k")!.revision).toBe(beforeRevision);
                expect(fake.leases).toEqual([]);
                expect(fake.handOffs).toEqual([]);
            } finally {
                store.close();
            }
        });

        it("falls back from changed or disabled run messages to the first open window and reports none without one", async () => {
            for (const invalid of ["hash", "disabled", "empty"] as const) {
                const chaId = await seedCharacter({ messages: invalid === "empty" ? [messages[0]] : messages });
                const store = testStore();
                try {
                    if (invalid !== "empty") {
                        const run = memoryRecords(["last"]).runs[0];
                        run.window = messages.slice(2).map((message, index) => ({
                            messageId: message.chatId,
                            hash: messageSourceHash(message as Message),
                            index: index + 2,
                        }));
                        writeMemory(store, chaId, "k", { runs: [run] });
                        const current = await readChat(chaId);
                        const changed = await batch({
                            chats: [
                                {
                                    characterId: chaId,
                                    chatId: "k",
                                    baseRevision: current.revision,
                                    ops:
                                        invalid === "hash"
                                            ? [{ op: "setText", id: "a2", text: "Changed reply" }]
                                            : [
                                                  {
                                                      op: "setMessage",
                                                      id: "a2",
                                                      message: { ...messages[3], disabled: true },
                                                  },
                                              ],
                                },
                            ],
                        });
                        expect(changed.status).toBe(200);
                    }
                    const before = await readChat(chaId);
                    const beforeMemory = readRecordSet(store.memory, chaId, "k");
                    const count = summaries().length;
                    state.summaries.push(analysis(0));
                    const result = await testJob(chaId);
                    expect(result.terminal).toMatchObject({
                        type: "done",
                        result: {
                            kind: "memoryTest",
                            customPrompt: false,
                            outcome: invalid === "empty" ? "none" : "recorded",
                            messageIds: invalid === "empty" ? [] : ["u1", "a1"],
                            patchCalled: false,
                        },
                    });
                    expect(summaries()).toHaveLength(count + (invalid === "empty" ? 0 : 1));
                    expect(await readChat(chaId)).toEqual(before);
                    expect(readRecordSet(store.memory, chaId, "k")).toEqual(beforeMemory);
                } finally {
                    store.close();
                }
            }
        });

        it("uses the cadence test window when omission leaves the newest run with no readable message", async () => {
            await patchHypaV3({ structured: { cadence: "everyTurn", omitUserMessages: true } });
            const chaId = await seedCharacter({ messages });
            const store = testStore();
            try {
                const run = memoryRecords(["last-user-only"]).runs[0];
                run.window = [{ messageId: "u2", index: 2, hash: messageSourceHash(messages[2] as Message) }];
                writeMemory(store, chaId, "k", { runs: [run] });
                const before = readRecordSet(store.memory, chaId, "k");
                state.summaries = [analysis(0)];
                const result = await testJob(chaId);
                expect(result.terminal).toMatchObject({
                    type: "done",
                    result: { kind: "memoryTest", outcome: "recorded", messageIds: ["u1", "a1"] },
                });
                const prompt = JSON.stringify(summaries()[0].body.messages);
                expect(prompt).toContain("[m:a1]");
                expect(prompt).toContain("First reply");
                expect(prompt).not.toContain("Second user");
                expect(prompt).not.toContain("First user");
                expect(readRecordSet(store.memory, chaId, "k")).toEqual(before);
            } finally {
                store.close();
            }
        });

        it("falls back to a fresh test window when screening now matches the newest recorded run", async () => {
            await patchHypaV3({
                structured: { cadence: "everyTurn", screening: { refusal: ["SECOND REPLY"], format: [] } },
            });
            const chaId = await seedCharacter({ messages });
            const store = testStore();
            try {
                const run = memoryRecords(["last"]).runs[0];
                run.window = messages.slice(2).map((message, index) => ({
                    messageId: message.chatId,
                    hash: messageSourceHash(message as Message),
                    index: index + 2,
                }));
                writeMemory(store, chaId, "k", { runs: [run] });
                const before = readRecordSet(store.memory, chaId, "k");
                state.summaries = [analysis(0)];
                const result = await testJob(chaId);
                expect(result.terminal).toMatchObject({
                    type: "done",
                    result: { kind: "memoryTest", outcome: "recorded", messageIds: ["u1", "a1"] },
                });
                expect(JSON.stringify(summaries()[0].body.messages)).toContain("First reply");
                expect(JSON.stringify(summaries()[0].body.messages)).not.toContain("Second reply");
                expect(readRecordSet(store.memory, chaId, "k")).toEqual(before);
            } finally {
                store.close();
            }
        });

        const commands = [
            { type: "memoryTest" },
            { type: "memoryThreadReview", threadIds: ["promise"] },
            { type: "memoryFlush" },
        ];
        it.each(commands)("refuses $type during a rebuild or when the memory writer cannot run", async (command) => {
            for (const reason of [
                "plugin",
                "trigger",
                "queued",
                "running",
                "adoption",
                "algorithm",
                "rebuild",
            ] as const) {
                fake.reset();
                await pluginSlot(reason === "plugin");
                await patchSettings({ memoryAlgorithmType: reason === "algorithm" ? "none" : "structuredMemory" });
                const chaId = await seedCharacter({
                    messages,
                    extra: reason === "trigger" ? { lowLevelAccess: true, triggerscript: [requestTrigger] } : {},
                });
                if (reason === "adoption")
                    await setChatMeta(chaId, {
                        hypaV3Data: {
                            summaries: [{ text: "Old memory", chatMemos: ["u1", "a1"], isImportant: false }],
                        },
                    });
                const status =
                    reason === "queued" || reason === "running"
                        ? {
                              kind: "structuredMemory" as const,
                              taskId: "existing",
                              state: reason,
                              done: 0,
                              total: 1,
                          }
                        : null;
                fake.setStatus(status);
                const store = testStore();
                try {
                    if (reason === "rebuild")
                        store.memory.rebuild.begin(
                            chaId,
                            "k",
                            { epoch, mode: "rebuild", plan: [["u1", "a1"]] },
                            rebuildSeed("rebuild", readRecordSet(store.memory, chaId, "k")!),
                        );
                    const beforeChat = await readChat(chaId);
                    const beforeMemory = readRecordSet(store.memory, chaId, "k");
                    const result = await job("command", chaId, { mode: "manual" }, { command, hooks: pluginHooks });
                    if (reason === "rebuild") {
                        expect(result.status).toBe(409);
                        expect(result.body).toEqual({ error: "memoryRebuilding" });
                        expect(result.events).toEqual([]);
                    } else
                        expect(result.terminal).toMatchObject({
                            type: "error",
                            message: expect.stringMatching(
                                {
                                    plugin: /plugin model/i,
                                    trigger: /request trigger/i,
                                    queued: /writer is working/i,
                                    running: /writer is working/i,
                                    adoption: /adopt or decline/i,
                                    algorithm: /not this chat's memory/i,
                                }[reason],
                            ),
                        });
                    expect(fake.service.status()).toEqual(status);
                    expect(fake.leases).toEqual([]);
                    expect(fake.records).toEqual([]);
                    expect(summaries()).toEqual([]);
                    expect(await readChat(chaId)).toEqual(beforeChat);
                    expect(readRecordSet(store.memory, chaId, "k")).toEqual(beforeMemory);
                } finally {
                    store.close();
                }
            }
        });

        it("stores a reply's tab requirement or paused notice even when its cadence hands off no task", async () => {
            for (const cadence of ["everyK", "manual"]) {
                await patchHypaV3({ structured: { cadence, cadenceTurns: 3 } });
                for (const reason of ["pluginModel", "requestTrigger", "writerPaused"]) {
                    fake.reset();
                    await pluginSlot(reason === "pluginModel");
                    const chaId = await seedCharacter({
                        messages,
                        extra:
                            reason === "requestTrigger"
                                ? { lowLevelAccess: true, triggerscript: [requestTrigger] }
                                : {},
                    });
                    if (reason === "writerPaused") {
                        const store = createResourceStore({
                            file: path.join(rootDir, "save", "data", "resources.sqlite"),
                            kinds: createKindRegistry(DEFAULT_RESOURCE_KINDS),
                        });
                        try {
                            writeMemory(store, chaId, "k", {
                                runs: Array.from({ length: 5 }, (_, index) => ({
                                    id: `failed-${index}`,
                                    window: [],
                                    model: "writer",
                                    inputTokens: 0,
                                    outputTokens: 0,
                                    durationMs: 0,
                                    result: "failed" as const,
                                })),
                            });
                        } finally {
                            store.close();
                        }
                    }
                    const sent = await job("send", chaId, { input: "Confirm both", userMessageId: "u3" });
                    expect(sent.terminal?.type, JSON.stringify(sent.terminal)).toBe("done");
                    const reply = (await readChat(chaId)).data.message.at(-1);
                    expect(reply.generationInfo).toMatchObject({
                        memory: {
                            state: reason === "writerPaused" ? "skipped" : "notAutomatic",
                            reason,
                        },
                    });
                    expect(fake.handOffs).toEqual([]);
                }
            }
        });

        it("refuses Record now from a held chat for server, Plugin and request-trigger writers", async () => {
            for (const mode of ["server", "plugin", "trigger"] as const) {
                fake.reset();
                fake.recordAnswer = {
                    outcome: "queued",
                    status: { kind: "structuredMemory", taskId: "record", state: "queued", done: 0, total: 0 },
                };
                await pluginSlot(mode === "plugin");
                const chaId = await seedCharacter({
                    messages,
                    extra: mode === "trigger" ? { lowLevelAccess: true, triggerscript: [requestTrigger] } : {},
                });
                await setChatMeta(chaId, {
                    hypaV3Data: { summaries: [{ text: "Old memory", chatMemos: ["u1", "a1"], isImportant: false }] },
                });
                const before = (await api(`/api/memory/structured/${chaId}/k`)).body;
                const callback = vi.fn(() => ({ outcome: "answered", value: { success: true, content: analysis(0) } }));
                const result = await job(
                    "command",
                    chaId,
                    { mode: "manual" },
                    {
                        command: { type: "memoryRecord", messageId: "a2" },
                        hooks: pluginHooks,
                        answerCallback: callback,
                    },
                );
                expect(result.terminal).toMatchObject({
                    type: "error",
                    message: expect.stringMatching(/adopt or decline/i),
                });
                expect(callback).not.toHaveBeenCalled();
                expect(fake.records).toEqual([]);
                expect(summaries()).toEqual([]);
                expect((await api(`/api/memory/structured/${chaId}/k`)).body).toEqual(before);
            }
        });

        it("keeps a held send from asking about a gap or handing off a waiting manual start", async () => {
            await patchPreset("modelProfiles", { maxContext: 900 });
            await patchHypaV3({
                gapConfirmTokens: 0,
                structured: {
                    cadence: "manual",
                    windowTurns: 1,
                    laneSplit: "manual",
                    laneTargets: { pages: 0, events: 0, evidence: 0, threads: 0 },
                },
            });
            fake.setPendingManual(true);
            const chaId = await seedCharacter();
            await setChatMeta(chaId, {
                hypaV3Data: { summaries: [{ text: "Old memory", chatMemos: ["m0", "m1"], isImportant: false }] },
            });
            const before = (await api(`/api/memory/structured/${chaId}/k`)).body;
            try {
                const result = await job(
                    "send",
                    chaId,
                    { input: "Continue the story", userMessageId: "next" },
                    { answer: () => "generate" },
                );
                expect(result.terminal?.type, JSON.stringify(result.terminal)).toBe("done");
                expect(questions(result.events)).toEqual([]);
                expect(fake.handOffs).toEqual([]);
                expect(fake.leases).toEqual([]);
                expect(summaries()).toEqual([]);
                expect((await readChat(chaId)).data.message.at(-1).generationInfo.memory).toMatchObject({
                    state: "notAutomatic",
                    reason: "awaitingAdoption",
                });
                expect((await api(`/api/memory/structured/${chaId}/k`)).body).toEqual(before);
            } finally {
                await patchPreset("modelProfiles", { maxContext: 5000 });
            }
        });

        it("record now and rebuild admit the chat switch even when the owner disagrees", async () => {
            for (const command of [
                { type: "memoryRecord", messageId: "a2" },
                { type: "memoryRebuild", mode: "rebuild", turns: 1 },
            ]) {
                const chaId = await seedCharacter({ messages });
                await setChatMeta(chaId, { memoryEnabled: false });
                const off = await job("command", chaId, { mode: "manual" }, { command });
                expect(off.terminal).toMatchObject({
                    type: "error",
                    message: expect.stringMatching(/memory is turned off/i),
                });
                await patchCharacter(chaId, { supaMemory: false });
                await setChatMeta(chaId, { memoryEnabled: true });
                fake.recordAnswer = {
                    outcome: "queued",
                    status: { kind: "structuredMemory", taskId: "record", state: "queued", done: 0, total: 0 },
                };
                const on = await job("command", chaId, { mode: "manual" }, { command });
                expect(on.terminal?.type, JSON.stringify(on.terminal)).toBe("done");
            }
        });

        it("validates record commands and hands the pressed message or resume to the memory service", async () => {
            const chaId = await seedCharacter({ messages });
            fake.recordAnswer = {
                outcome: "queued",
                status: { kind: "structuredMemory", taskId: "record", state: "queued", done: 0, total: 0 },
            };
            for (const command of [{ type: "memoryRecord", messageId: "a2" }, { type: "memoryRecord" }]) {
                const result = await job("command", chaId, { mode: "manual" }, { command });
                expect(result.terminal?.type, JSON.stringify(result)).toBe("done");
            }
            expect(
                fake.records.map(({ input, options }) => ({ kind: input.kind, chatRef: input.chatRef, options })),
            ).toEqual([
                { kind: "structuredMemory", chatRef: { chaId, chatId: "k" }, options: { through: "a2" } },
                { kind: "structuredMemory", chatRef: { chaId, chatId: "k" }, options: {} },
            ]);
            expect((await readChat(chaId)).data.message).toEqual(messages);
            for (const messageId of ["", null, 42]) {
                const invalid = await job(
                    "command",
                    chaId,
                    { mode: "manual" },
                    { command: { type: "memoryRecord", messageId } },
                );
                expect(invalid.status).toBe(400);
            }
            const user = await job(
                "command",
                chaId,
                { mode: "manual" },
                { command: { type: "memoryRecord", messageId: "u1" } },
            );
            expect(user.terminal).toMatchObject({ type: "error" });
            expect(fake.records).toHaveLength(2);
            fake.recordAnswer = { outcome: "refused", reason: "queueFull" };
            const full = await job(
                "command",
                chaId,
                { mode: "manual" },
                { command: { type: "memoryRecord", messageId: "a2" } },
            );
            expect(full.terminal).toMatchObject({ type: "error", message: expect.stringContaining("Too many chats") });
        });

        it("refuses a job's replacement when the old event loses its re-record intent during the provider call", async () => {
            await pluginSlot(true);
            for (const change of ["retracted", "unmarked", "removed"] as const) {
                const chaId = await seedCharacter({ messages: messages.slice(0, 2) });
                const store = createResourceStore({
                    file: path.join(rootDir, "save", "data", "resources.sqlite"),
                    kinds: createKindRegistry(DEFAULT_RESOURCE_KINDS),
                });
                try {
                    const event = { ...memoryRecords(["old"]).events[0], rerecord: true };
                    event.sources = messages
                        .slice(0, 2)
                        .map((m, index) => ({ messageId: m.chatId, index, hash: messageSourceHash(m as Message) }));
                    writeMemory(store, chaId, "k", { events: [event] });
                    let calls = 0;
                    const result = await job(
                        "command",
                        chaId,
                        { mode: "manual" },
                        {
                            command: { type: "memoryRecord", messageId: "a1" },
                            hooks: pluginHooks,
                            answerCallback: () => {
                                calls += 1;
                                const { rerecord, ...old } = store.memory.readRecord(chaId, "k", "events", "old")!.data;
                                writeMemory(
                                    store,
                                    chaId,
                                    "k",
                                    change === "removed"
                                        ? { remove: { events: ["old"] } }
                                        : {
                                              events: [
                                                  {
                                                      ...old,
                                                      ...(change === "retracted"
                                                          ? { status: "retracted" as const, rerecord: true }
                                                          : {}),
                                                  },
                                              ],
                                          },
                                );
                                return { outcome: "answered", value: { success: true, content: analysis(0) } };
                            },
                        },
                    );
                    expect(calls, JSON.stringify(result)).toBe(1);
                    expect(
                        store.memory.readContents(chaId, "k")!.events.map(({ id, status }) => ({ id, status })),
                        change,
                    ).toEqual(
                        change === "removed"
                            ? []
                            : [{ id: "old", status: change === "retracted" ? "retracted" : "active" }],
                    );
                } finally {
                    store.close();
                }
            }
        });

        it("records tab-bound windows in order on the owner's job channel through the newest reply", async () => {
            await patchHypaV3({ structured: { cadence: "manual" } });
            for (const plugin of [true, false]) {
                fake.reset();
                await pluginSlot(plugin);
                const chaId = await seedCharacter({
                    messages,
                    extra: plugin ? {} : { lowLevelAccess: true, triggerscript: [requestTrigger] },
                });
                state.summaries = [analysis(0), analysis(1)];
                state.summaryIndex = 0;
                const callbacks: any[] = [];
                const result = await job(
                    "command",
                    chaId,
                    { mode: "manual" },
                    {
                        command: { type: "memoryRecord", messageId: "a2" },
                        hooks: pluginHooks,
                        answerCallback: (event) => {
                            callbacks.push(event);
                            return {
                                outcome: "answered",
                                value: { success: true, content: analysis(callbacks.length - 1) },
                            };
                        },
                    },
                );
                expect(result.terminal?.type, JSON.stringify(result.terminal)).toBe("done");
                const data = (await api(`/api/memory/structured/${chaId}/k`)).body;
                expect(data.events).toHaveLength(2);
                const records = await Promise.all(
                    data.events.map(
                        async ({ id }: { id: string }) =>
                            (await api(`/api/memory/structured/${chaId}/k/records/events/${id}`)).body,
                    ),
                );
                expect(
                    records.map((record) =>
                        record.data.sources.map((source: { messageId: string }) => source.messageId),
                    ),
                ).toEqual([
                    ["u1", "a1"],
                    ["u2", "a2"],
                ]);
                const chat = (await readChat(chaId)).data;
                expect(
                    chat.message
                        .filter((message: any) => message.role === "char")
                        .map((message: any) => message.generationInfo?.memory?.state),
                ).toEqual(["recorded", "recorded"]);
                expect(fake.records).toEqual([]);
                expect(fake.leases).toHaveLength(1);
                expect(fake.leases[0].released).toBe(true);
                if (plugin) {
                    expect(callbacks).toHaveLength(2);
                    expect(callbacks.every((event) => event.name === "provider")).toBe(true);
                } else {
                    expect(callbacks).toEqual([]);
                    expect(summaries().map((entry) => entry.body.messages[0].content)).toEqual([
                        "Request trigger reached the memory writer",
                        "Request trigger reached the memory writer",
                    ]);
                }
            }
        });
    });
});
