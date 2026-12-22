// @vitest-environment node
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseContextReport } from "../../../shared/contextReport.ts";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
    type GenerationPreviewResult,
    type StructuredMemoryTaskInput,
    NO_GENERATION_HOOKS,
} from "../../../shared/jobs.ts";
import { LLMFormat, type LLMModel, LLMProvider, LLMTokenizer } from "../../../shared/llm.ts";
import { createResourceStore } from "../data/resourceStore.ts";
import { createKindRegistry, DEFAULT_RESOURCE_KINDS } from "../data/kinds.ts";
import { messageSourceHash } from "../data/memoryStore.ts";
import type { Message } from "../../../shared/database.ts";
import { parseAnalysis } from "../prompt/memory/structured/analysis.ts";
import { readRecordSet } from "../prompt/memory/structured/rebuild.ts";
import { newScenePage } from "../prompt/memory/structured/pages.ts";
import { confirmedWindows, writerCadence, writerCeiling } from "../prompt/memory/structured/window.ts";
import { memoryRecords, writeMemory } from "./memoryFixtures.ts";
import * as localModels from "../prompt/transformers.ts";
import {
    analysis,
    api,
    batch,
    blockingStack,
    candidateReply,
    defaultMemorySettings,
    embedCalls,
    installChatMemoryConnection,
    job,
    mains,
    patchHypaV3,
    patchPreset,
    patchSettings,
    presetId,
    questions,
    readChat,
    registerMemoryJobsHooks,
    rootDir,
    seedCharacter,
    server,
    setChatMeta,
    setupStructuredMemoryJobs,
    single,
    stack,
    state,
    summaries,
    transformers,
    upstream,
    use,
} from "./memoryJobsHarness.ts";

registerMemoryJobsHooks();

describe("structured memory job hand-offs", () => {
    const { fake, messages } = setupStructuredMemoryJobs();

    describe("candidate memory confirmation", () => {
        beforeEach(() => vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] }));
        afterEach(() => vi.useRealTimers());

        async function windowsFor(messages: Message[], confirmedBefore: string) {
            const presets = (await single("hypaV3Presets")).data;
            return confirmedWindows({
                messages,
                confirmedBefore,
                recorded: { messages: new Set(), greeting: false },
                cadence: writerCadence({ hypaV3Presets: presets.items, hypaV3PresetId: presets.selectedId }),
                maxContext: 5000,
                tokenizer: { tokenizeChat: async () => 1 },
                limit: 10,
            });
        }

        it("rerolls in place with no carrier or candidate text in writer windows, HypaV3 input, or the prompt", async () => {
            for (const algorithm of ["structuredMemory", "hypaV3"]) {
                fake.reset();
                fake.setPendingManual(algorithm === "hypaV3");
                upstream.length = 0;
                embedCalls.length = 0;
                await patchSettings({
                    memoryAlgorithmType: algorithm === "structuredMemory" ? algorithm : "none",
                    hypaV3: algorithm === "hypaV3",
                });
                const carrier = candidateReply();
                const chaId = await seedCharacter({ messages: [...messages.slice(0, 3), { ...carrier }] });
                state.mainTexts = ["Regenerated reply: the beacon shines gold."];
                const result = await job("reroll", chaId, { rerollMessageId: "a2" });
                expect(result.terminal, JSON.stringify(result)).toMatchObject({ type: "done", messageId: "a2" });
                const stored = (await readChat(chaId)).data.message as Message[];
                expect(stored.map(({ chatId }) => chatId)).toEqual(["u1", "a1", "u2", "a2"]);
                const reply = stored.at(-1)!;
                expect(reply.data).toBe("Regenerated reply: the beacon shines gold.");
                expect(reply.candidates![reply.selected!].data).toBe(reply.data);
                if (algorithm === "structuredMemory") {
                    expect(fake.handOffs).toHaveLength(1);
                    expect(fake.handOffs[0]).toMatchObject({ kind: "structuredMemory", confirmedBefore: "u2" });
                    expect(writerCeiling(stored)).toBe("u2");
                    const input = fake.handOffs[0] as unknown as StructuredMemoryTaskInput;
                    const windows = await windowsFor(stored, input.confirmedBefore);
                    expect(windows!.map(({ messages }) => messages.map(({ data }) => data))).toEqual([
                        ["First user", "First reply"],
                    ]);
                } else {
                    expect(fake.handOffs).toHaveLength(1);
                    const input = fake.handOffs[0];
                    expect(
                        input.history
                            .filter(({ memo }) => ["u1", "a1", "u2", "a2"].includes(memo ?? ""))
                            .map(({ memo, content }) => ({ memo, content })),
                    ).toEqual([
                        { memo: "u1", content: "First user" },
                        { memo: "a1", content: "First reply" },
                        { memo: "u2", content: "Second user" },
                    ]);
                    expect(
                        input.sources.filter((source) => source.kind === "message").map((source) => source.id),
                    ).toEqual(["u1", "a1", "u2"]);
                    for (const { data } of carrier.candidates!) expect(JSON.stringify(input)).not.toContain(data);
                }
                const inputs = JSON.stringify({
                    requests: upstream.map(({ body }) => body.messages),
                    embeddings: embedCalls.map(({ input }) => input),
                });
                expect(inputs).toContain("Second user");
                for (const text of [...carrier.candidates!.map(({ data }) => data), reply.data]) {
                    expect(inputs).not.toContain(text);
                }
            }
        });

        it("confirms only the selected candidate in the writer window after the next send", async () => {
            const carrier = candidateReply();
            const chaId = await seedCharacter({ messages: [...messages.slice(0, 3), { ...carrier }] });
            const result = await job("send", chaId, { input: "Keep the blue beacon", userMessageId: "u3" });
            expect(result.terminal?.type, JSON.stringify(result)).toBe("done");
            expect(fake.handOffs).toHaveLength(1);
            expect(fake.handOffs[0]).toMatchObject({ kind: "structuredMemory", confirmedBefore: "u3" });
            const stored = (await readChat(chaId)).data.message as Message[];
            expect(stored.find(({ chatId }) => chatId === "a2")!.data).toBe(carrier.data);
            const input = fake.handOffs[0] as unknown as StructuredMemoryTaskInput;
            const windows = await windowsFor(stored, input.confirmedBefore);
            expect(windows!.map(({ messages }) => messages.map(({ data }) => data))).toEqual([
                ["First user", "First reply"],
                ["Second user", "Selected reply: the beacon shines blue."],
            ]);
            expect(windows!.flatMap(({ sources }) => sources.map(({ messageId }) => messageId))).toEqual([
                "u1",
                "a1",
                "u2",
                "a2",
            ]);
        });
    });

    describe("approved Structured Memory gaps", () => {
        // Real network and storage, with the job's timers held still: no provider or tokenizer races
        // a production deadline, and the socket terminal is the synchronization point.
        beforeEach(async () => {
            vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
            await patchPreset("modelProfiles", { maxContext: 900 });
            await patchPreset("presets", { temperature: 73 });
            await patchHypaV3({
                gapConfirmTokens: 0,
                structured: {
                    cadence: "everyTurn",
                    windowTurns: 1,
                    laneSplit: "manual",
                    laneTargets: { pages: 0, events: 0, evidence: 0, threads: 0 },
                },
            });
        });
        afterEach(async () => {
            vi.useRealTimers();
            await patchPreset("modelProfiles", { maxContext: 5000 });
            await patchPreset("presets", { temperature: 80 });
            await patchSettings({ autoContinueChat: false });
        });
        const openStore = () =>
            createResourceStore({
                file: path.join(rootDir, "save", "data", "resources.sqlite"),
                kinds: createKindRegistry(DEFAULT_RESOURCE_KINDS),
            });

        it.each(["chat-memory", "deleted"])(
            "runs an approved Structured Memory gap with connection %s and keeps the reply on the main slot",
            async (connection) => {
                await installChatMemoryConnection();
                const chaId = await seedCharacter();
                await setChatMeta(chaId, { memoryProfileId: connection });
                state.summaries = Array.from({ length: 24 }, (_, index) => analysis(index));
                const result = await job(
                    "send",
                    chaId,
                    { input: "Continue", userMessageId: "latest" },
                    { answer: () => "generate" },
                );
                expect(result.terminal?.type, JSON.stringify(result.terminal)).toBe("done");
                expect(questions(result.events).map(({ kind }) => kind)).toEqual(["memoryGap"]);
                expect(mains().map(({ body }) => body.model)).toEqual(["m"]);
                const store = openStore();
                try {
                    const records = readRecordSet(store.memory, chaId, "k")!;
                    if (connection === "deleted") {
                        expect(summaries()).toEqual([]);
                        expect(records.events).toEqual([]);
                        expect(
                            records.contents.runs.map(
                                ({ id }) => store.memory.readRecord(chaId, "k", "runs", id)!.data,
                            ),
                        ).toEqual([
                            expect.objectContaining({
                                result: "failed",
                                error: "Cannot send the request: the connection it names no longer exists.",
                            }),
                        ]);
                        const reply = (await readChat(chaId)).data.message.at(-1);
                        expect(reply.data).toBe("Main reply.");
                        expect(reply.generationInfo.context.memory).toMatchObject({
                            kind: "structuredMemory",
                            coverage: "gap",
                            writer: { state: "failed" },
                        });
                    } else {
                        expect(summaries().length).toBeGreaterThan(0);
                        expect(summaries().map(({ body }) => body.model)).toEqual(
                            summaries().map(() => "chat-memory-model"),
                        );
                        expect(records.events.length).toBeGreaterThan(0);
                        expect(records.contents.runs.every(({ result }) => result === "recorded")).toBe(true);
                    }
                } finally {
                    store.close();
                }
            },
        );

        it("trimming only blank history leaves coverage intact and asks no memory gap question", async () => {
            const chaId = await seedCharacter({
                extra: { firstMessage: "" },
                // Per-message overhead alone exceeds the 900-token context. The nonblank history
                // fits, so the trim can free enough tokens without losing any of its four messages.
                messages: [
                    ...Array.from({ length: 300 }, (_, i) => ({ chatId: `blank-${i}`, role: "user", data: "" })),
                    ...messages,
                ],
            });
            // Answer an unexpected question as well, so a regression fails an assertion, not a timeout.
            const result = await job("send", chaId, {}, { answer: () => "continue" });
            expect(result.terminal?.type, JSON.stringify(result.terminal)).toBe("done");
            const reply = (await readChat(chaId)).data.message.at(-1);
            const report = parseContextReport(reply.generationInfo.context);
            expect(report?.memory).toMatchObject({ kind: "structuredMemory", coverage: "covered", gapTokens: 0 });
            expect(report?.history).toMatchObject({ total: 4, kept: 4, droppedTokens: 0 });
            expect(questions(result.events)).toEqual([]);
            expect(summaries()).toEqual([]);
        });

        it("reports required memory overflow with its own status before any embedding", async () => {
            const presetRecord = (await single("hypaV3Presets")).data;
            const priorSettings = presetRecord.items.find(
                (item: { id: string }) => item.id === presetRecord.selectedId,
            ).settings;
            await patchSettings({ hypaModel: "MiniLM" });
            await patchHypaV3({
                budgetMode: "tokens",
                memoryBudgetTokens: 100,
                structured: {
                    cadence: "manual",
                    requiredCap: 1,
                    laneSplit: "manual",
                    laneTargets: { pages: 500, events: 0, evidence: 0, threads: 0 },
                },
            });
            const chaId = await seedCharacter({ messages });
            const store = openStore();
            const embeddings = vi.spyOn(transformers, "runEmbedding");
            try {
                const [scene, ada] = memoryRecords(["scene", "ada"]).pages;
                Object.assign(scene, { type: "scene", title: "Gate scene", participants: ["ada"] });
                Object.assign(ada, { type: "character", title: "Ada" });
                writeMemory(store, chaId, "k", { pages: [scene, ada] });
                for (const refusal of [
                    new localModels.TransformersQueueFullError(),
                    new localModels.TransformersQueueWaitError(),
                ]) {
                    embeddings.mockClear().mockRejectedValue(refusal);
                    const result = await job("send", chaId);
                    // The required pages are refused before retrieval embeds anything, so a refusing
                    // local model is never reached and cannot turn the refusal into its own error.
                    expect(embeddings).not.toHaveBeenCalled();
                    expect(result.terminal).toMatchObject({
                        type: "error",
                        code: "memoryRequiredOverCap",
                        status: 500,
                        message: expect.stringContaining("required memory pages"),
                    });
                    expect(upstream).toEqual([]);
                }
            } finally {
                embeddings.mockRestore();
                store.close();
                await patchHypaV3(priorSettings);
            }
        });

        it("required overflow ends send and preview jobs without a chat write or provider request under inlay errors", async () => {
            const presetRecord = (await single("hypaV3Presets")).data;
            const priorSettings = presetRecord.items.find(
                (item: { id: string }) => item.id === presetRecord.selectedId,
            ).settings;
            await patchSettings({ inlayErrorResponse: true });
            const chaId = await seedCharacter({
                messages: [...messages, { chatId: "u3", role: "user", data: "Continue" }],
            });
            const store = openStore();
            try {
                const [scene, charter] = memoryRecords(["scene", "charter"]).pages;
                Object.assign(scene, {
                    type: "scene",
                    title: "Gate scene",
                    participants: [],
                    sections: [{ ...scene.sections[0], body: "The gate remains closed. ".repeat(100) }],
                });
                Object.assign(charter, {
                    type: "concept",
                    title: "Binding charter",
                    contextMode: "always",
                    sections: [{ ...charter.sections[0], heading: "rules" }],
                });
                writeMemory(store, chaId, "k", { pages: [scene, charter] });
                const before = await readChat(chaId);
                const contents = store.memory.readContents(chaId, "k");
                for (const requiredCap of [1, 10000]) {
                    await patchHypaV3({
                        budgetMode: "tokens",
                        memoryBudgetTokens: 100,
                        structured: {
                            requiredCap,
                            cadence: "manual",
                            laneSplit: "manual",
                            laneTargets: { pages: 0, events: 0, evidence: 0, threads: 0 },
                        },
                    });
                    for (const kind of ["send", "preview", "previewPrompt"]) {
                        const result = await job(kind, chaId);
                        expect(result.terminal).toMatchObject({
                            type: "error",
                            message: expect.stringContaining("required memory pages"),
                            code: "memoryRequiredOverCap",
                        });
                        if (result.terminal?.type !== "error") throw new Error(JSON.stringify(result.terminal));
                        expect(result.terminal.message).toContain("Gate scene (");
                        expect(result.terminal.message).toContain("Binding charter (");
                        expect(result.terminal.message).toContain(`over the limit of ${requiredCap === 1 ? 1 : 100}`);
                        expect(await readChat(chaId)).toEqual(before);
                        expect(store.memory.readContents(chaId, "k")).toEqual(contents);
                        expect(upstream).toEqual([]);
                        expect(questions(result.events)).toEqual([]);
                        expect(fake.handOffs).toEqual([]);
                    }
                }
            } finally {
                store.close();
                await patchHypaV3(priorSettings);
            }
        });

        it.each([
            { body: "돌다리", overCap: false, behavior: "sends the saved scene at the required-page limit" },
            {
                body: "돌다리 A",
                overCap: true,
                behavior: "refuses the saved scene one token above the required-page limit",
            },
            {
                body: "돌다리 A",
                overCap: true,
                plugin: true,
                behavior: "matches the saved scene charge to the bound plugin model's refusal",
            },
        ])("$behavior", async ({ body, overCap, plugin }) => {
            const limit = plugin ? 8 : 7;
            const presetRecord = (await single("hypaV3Presets")).data;
            const priorSettings = presetRecord.items.find(
                ({ id }: { id: string }) => id === presetRecord.selectedId,
            ).settings;
            onTestFinished(() => patchHypaV3(priorSettings));
            await patchHypaV3({
                budgetMode: "tokens",
                memoryBudgetTokens: 200,
                structured: {
                    cadence: "manual",
                    requiredCap: limit,
                    laneSplit: "manual",
                    laneTargets: { flow: 0, pages: 0, events: 0, evidence: 0, threads: 0 },
                },
            });
            const pluginModel: LLMModel | undefined = plugin
                ? {
                      id: "pluginmodel:::scene-counter",
                      name: "scene-counter",
                      shortName: "scene-counter",
                      fullName: "scene-counter",
                      internalID: "scene-counter",
                      flags: [],
                      parameters: [],
                      provider: LLMProvider.AsIs,
                      format: LLMFormat.Plugin,
                      tokenizer: LLMTokenizer.tiktokenCl100kBase,
                  }
                : undefined;
            if (pluginModel) {
                onTestFinished(() => patchPreset("modelProfiles", { modelId: "reverse_proxy" }));
                await patchPreset("modelProfiles", { modelId: pluginModel.id });
            }
            const chaId = await seedCharacter({ messages: [], extra: { firstMessage: "" } });
            await setChatMeta(chaId, { memoryEnabled: true, memoryMode: "structuredMemory" });
            const store = openStore();
            try {
                const scene = newScenePage("scene");
                scene.sections = [{ heading: "place", body, provenance: [], sources: [], locked: false, updatedAt: 1 }];
                writeMemory(store, chaId, "k", { pages: [scene] });
                const route = `/api/memory/structured/${chaId}/k/records/pages/scene?sceneBudget=1`;
                if (pluginModel) {
                    const unregistered = await api(route);
                    expect(unregistered.status).toBe(200);
                    expect(unregistered.body).not.toHaveProperty("sceneBudget");
                }
                const read = await api(
                    pluginModel ? `${route}&pluginModel=${encodeURIComponent(JSON.stringify(pluginModel))}` : route,
                );
                const input = "Continue the scene.";
                const { terminal } = await job(
                    "send",
                    chaId,
                    { input, userMessageId: "question" },
                    pluginModel
                        ? {
                              hooks: {
                                  ...NO_GENERATION_HOOKS,
                                  providers: [{ name: pluginModel.name, model: pluginModel }],
                              },
                          }
                        : {},
                );
                const history = (await readChat(chaId)).data.message as Message[];
                const tokens = limit + Number(overCap);

                if (overCap) {
                    expect(terminal).toMatchObject({
                        type: "error",
                        stage: "assembly",
                        code: "memoryRequiredOverCap",
                        message: `Error: The required memory pages need ${tokens} tokens, over the limit of ${limit}: Scene (${tokens}). Shorten the scene, or raise the required-page limit in Memory settings.`,
                    });
                    expect(upstream).toEqual([]);
                    expect(server.context.requestHistory.list({ chaId, chatId: "k" }).items).toEqual([]);
                    expect(history.map(({ role, data }) => [role, data])).toEqual([["user", input]]);
                } else {
                    expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
                    expect(mains()).toHaveLength(1);
                    expect(mains()[0].body.messages).toContainEqual(
                        expect.objectContaining({ content: expect.stringContaining(`Scene | place: ${body}`) }),
                    );
                    expect(history.at(-1)).toMatchObject({ role: "char", data: "Main reply." });
                    expect(parseContextReport(history.at(-1)?.generationInfo?.context)?.memory?.items).toContainEqual(
                        expect.objectContaining({ id: scene.id, lane: "required", tokens }),
                    );
                }
                expect(read.status).toBe(200);
                expect(read.body).toMatchObject({
                    data: scene,
                    sceneBudget: { tokens, requiredTokens: tokens, limit },
                });
                expect(store.memory.readRecord(chaId, "k", "pages", scene.id)?.data).toEqual(scene);
            } finally {
                store.close();
            }
        });

        it("sends all three Korean scene fields at the writer limit within the default required-page cap", async () => {
            const presetRecord = (await single("hypaV3Presets")).data;
            const priorSettings = presetRecord.items.find(
                ({ id }: { id: string }) => id === presetRecord.selectedId,
            ).settings;
            onTestFinished(() => patchHypaV3(priorSettings));
            await patchPreset("modelProfiles", { maxContext: 5000 });
            await patchHypaV3({
                budgetMode: "tokens",
                memoryBudgetTokens: 2500,
                structured: {
                    cadence: "manual",
                    laneSplit: "manual",
                    laneTargets: { flow: 0, pages: 0, events: 0, evidence: 0, threads: 0 },
                },
            });

            const text = "오래된 돌다리 옆에서 등불이 길을 밝힌다. ".repeat(40).slice(0, 900);
            const parsed = parseAnalysis(
                JSON.stringify({ event: JSON.parse(analysis(0)), scene: { place: text, time: text, state: text } }),
            );
            if (!parsed.ok || !parsed.analysis.scene) throw new Error("Expected a scene from the writer");
            const draft = parsed.analysis.scene;
            const fields = ["place", "time", "state"] as const;
            const scene = newScenePage("scene");
            scene.sections = fields.map((heading) => ({
                heading,
                body: draft[heading],
                provenance: [],
                sources: [],
                locked: false,
                updatedAt: 1,
            }));

            const chaId = await seedCharacter({ messages: [], extra: { firstMessage: "" } });
            await setChatMeta(chaId, { memoryEnabled: true, memoryMode: "structuredMemory" });
            const store = openStore();
            try {
                writeMemory(store, chaId, "k", { pages: [scene] });
            } finally {
                store.close();
            }

            const { terminal } = await job("send", chaId, {
                input: "Continue the scene.",
                userMessageId: "question",
            });
            expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
            expect(scene.sections.map(({ body }) => body.length)).toEqual([600, 600, 600]);
            expect(mains()).toHaveLength(1);
            const body = text.slice(0, 600).trim();
            const expectedScene = ["Scene", ...fields.map((heading) => `${heading}: ${body}`)].join(" | ");
            expect(mains()[0].body.messages).toContainEqual(
                expect.objectContaining({ content: expect.stringContaining(expectedScene) }),
            );

            const read = await api(`/api/memory/structured/${chaId}/k/records/pages/scene?sceneBudget=1`);
            expect(read.status).toBe(200);
            const budget = read.body.sceneBudget;
            expect(budget).toMatchObject({ limit: 1500, tokens: expect.any(Number) });
            expect(budget.requiredTokens).toBe(budget.tokens);
            expect(budget.tokens).toBeLessThanOrEqual(1500);
            const reply = (await readChat(chaId)).data.message.at(-1);
            expect(reply).toMatchObject({ role: "char", data: "Main reply." });
            expect(parseContextReport(reply.generationInfo.context)?.memory?.items).toContainEqual(
                expect.objectContaining({ id: scene.id, lane: "required", tokens: budget.tokens }),
            );
        });

        it("keeps screened text and retrieval in the send while storing the gap token report", async () => {
            await patchPreset("modelProfiles", { maxContext: 5000 });
            await patchHypaV3({ gapConfirmTokens: 10000, structured: { cadence: "manual", windowTurns: 1 } });
            const chaId = await seedCharacter({
                messages: [...messages, { chatId: "u3", role: "user", data: "Continue" }],
            });
            const store = openStore();
            try {
                const records = memoryRecords(["recorded"]);
                records.events[0].sources = messages
                    .slice(0, 2)
                    .map((m, index) => ({ messageId: m.chatId, index, hash: messageSourceHash(m as Message) }));
                writeMemory(store, chaId, "k", records);
                const before = readRecordSet(store.memory, chaId, "k");
                const plain = await job("preview", chaId);
                await patchHypaV3({
                    gapConfirmTokens: 10000,
                    structured: { cadence: "manual", windowTurns: 1, screening: { refusal: ["reply"], format: [] } },
                });
                const screened = await job("preview", chaId);
                expect(plain.terminal?.type).toBe("done");
                expect(screened.terminal?.type).toBe("done");
                if (plain.terminal?.type !== "done" || screened.terminal?.type !== "done")
                    throw new Error("Preview failed");
                const baseline = plain.terminal.result as { messages: unknown[]; context: unknown };
                const filtered = screened.terminal.result as { messages: unknown[]; context: unknown };
                expect(filtered.messages).toEqual(baseline.messages);
                expect(parseContextReport(filtered.context)?.memory?.items).toEqual(
                    parseContextReport(baseline.context)?.memory?.items,
                );
                const result = await job("send", chaId);
                expect(result.terminal?.type).toBe("done");
                const prompt = JSON.stringify(mains()[0].body.messages);
                expect(prompt).toContain("Second reply");
                expect(
                    mains()[0]
                        .body.messages.filter((message: { role: string }) => message.role === "assistant")
                        .map((message: { content: string }) => message.content),
                ).not.toContain("First reply");
                expect(prompt).toContain('character: \\"First reply');
                expect(prompt).not.toContain("[m:");
                const reply = (await readChat(chaId)).data.message.at(-1);
                const report = parseContextReport(reply.generationInfo.context);
                expect(report?.memory?.items).toEqual(
                    expect.arrayContaining([expect.objectContaining({ id: "a1", lane: "evidence", verified: true })]),
                );
                expect(report?.memory?.gapTokens).toBe(0);
                expect(report?.memory?.confirmedThrough).toBeUndefined();
                expect(readRecordSet(store.memory, chaId, "k")).toEqual(before);
            } finally {
                store.close();
            }
        });

        it("loads stored pages and scene participants into a successful send even when page embeddings fail", async () => {
            const presetRecord = (await single("hypaV3Presets")).data;
            const priorSettings = presetRecord.items.find(
                (item: { id: string }) => item.id === presetRecord.selectedId,
            ).settings;
            await patchPreset("modelProfiles", { maxContext: 5000 });
            await patchHypaV3({
                budgetMode: "tokens",
                memoryBudgetTokens: 1500,
                structured: {
                    cadence: "manual",
                    requiredCap: 1000,
                    laneSplit: "manual",
                    laneTargets: { pages: 500, events: 0, evidence: 0, threads: 0 },
                },
            });
            const chaId = await seedCharacter({
                messages: [...messages, { chatId: "u3", role: "user", data: "Continue" }],
            });
            const store = openStore();
            try {
                const [scene, ada, charter] = memoryRecords(["scene", "ada", "charter"]).pages;
                Object.assign(scene, { type: "scene", title: "Gate scene", participants: ["ada"], sections: [] });
                Object.assign(ada, {
                    type: "character",
                    title: "Ada",
                    sections: [{ ...ada.sections[0], heading: "currentState", body: "Waiting at the gate" }],
                });
                Object.assign(charter, {
                    type: "concept",
                    contextMode: "always",
                    title: "Charter",
                    sections: [{ ...charter.sections[0], heading: "rules" }],
                });
                writeMemory(store, chaId, "k", { pages: [scene, ada, charter] });
                state.embedMode = "leak";
                const result = await job("send", chaId);
                expect(result.terminal?.type, JSON.stringify(result.terminal)).toBe("done");
                expect(mains()).toHaveLength(1);
                const prompt = mains()[0]
                    .body.messages.map((message: { content: string }) => message.content)
                    .join("\n");
                expect(prompt).toContain("\nGate scene | present: Ada");
                expect(prompt).toContain("\nAda | currentState: Waiting at the gate");
                expect(prompt).toContain("\nCharter");
                expect(prompt).not.toContain("[m:");
                expect(embedCalls.length).toBeGreaterThan(0);
                expect(summaries()).toEqual([]);
                const reply = (await readChat(chaId)).data.message.at(-1);
                expect(reply.data).toBe("Main reply.");
                expect(reply.generationInfo.context.memory.items).toEqual(
                    expect.arrayContaining([
                        expect.objectContaining({ id: "scene", kind: "page", lane: "required", verified: true }),
                        expect.objectContaining({ id: "charter", kind: "page", lane: "required", verified: true }),
                        expect.objectContaining({ id: "ada", kind: "page", lane: "pages", verified: true }),
                    ]),
                );
            } finally {
                store.close();
                await patchHypaV3(priorSettings);
            }
        });

        describe("story-date anchors", () => {
            const rule =
                "These records are authoritative for the past, and the scene for the present; recent messages win over both.";
            const anchor = "Current point: Turn 3; story date 2025-04-03.";
            const event = "Turn 1: (2025-04-01) Bridge crossing: We crossed the bridge.";
            /** The entries the events make: the card in one, or the dynamic section and the anchor after it. */
            const datedEntries = (apart: boolean) =>
                apart
                    ? [`${rule}\n\nEarlier events:\n[Turn 1 event]\n${event}`, anchor]
                    : [`${rule}\n\nEarlier events:\n${event}\n\n${anchor}`];

            async function seedDatedEvents(apart: boolean, rangeStart: number) {
                const memoryPresets = (await single("hypaV3Presets")).data;
                const previous = memoryPresets.items.find(
                    ({ id }: { id: string }) => id === memoryPresets.selectedId,
                ).settings;
                onTestFinished(() => patchHypaV3(previous));
                await patchHypaV3({
                    budgetMode: "tokens",
                    memoryBudgetTokens: 300,
                    structured: {
                        cadence: "manual",
                        windowTurns: 1,
                        flowEvents: 0,
                        laneSplit: "manual",
                        laneTargets: { flow: 0, events: 200, pages: 0, threads: 0, evidence: 0 },
                    },
                });
                const presets = (await single("presets")).data;
                const preset = presets.find(({ id }: { id: string }) => id === presetId);
                onTestFinished(() => patchPreset("presets", { promptTemplate: preset.promptTemplate ?? null }));
                await patchPreset("presets", {
                    promptTemplate: apart
                        ? [{ type: "dynamic" }, { type: "chat", rangeStart, rangeEnd: "end" }]
                        : [{ type: "chat", rangeStart, rangeEnd: "end" }],
                });

                const history = [
                    { role: "char", chatId: "old", data: "We crossed the bridge." },
                    { role: "user", chatId: "middle", data: "Where now?" },
                    { role: "char", chatId: "new", data: "The lantern is lit." },
                    { role: "user", chatId: "question", data: "Do you remember the bridge?" },
                ] satisfies Message[];
                const chaId = await seedCharacter({ messages: history, extra: { firstMessage: "" } });
                const store = openStore();
                try {
                    const events = [
                        { index: 0, title: "Bridge crossing", day: 1 },
                        { index: 2, title: "Lantern lit", day: 3 },
                    ].map(({ index, title, day }) => {
                        const message = history[index];
                        return {
                            ...memoryRecords([message.chatId], title).events[0],
                            summary: message.data,
                            storyTime: { text: "", date: { year: 2025, month: 4, day } },
                            sources: [{ messageId: message.chatId, index, hash: messageSourceHash(message) }],
                        };
                    });
                    writeMemory(store, chaId, "k", { events });
                } finally {
                    store.close();
                }
                return chaId;
            }

            it.each([
                {
                    apart: true,
                    rangeStart: -1,
                    behavior: "sends the anchor beside a dated event with a last-message range",
                },
                { apart: false, rangeStart: 0, behavior: "sends one anchor with joined memory placement" },
            ])("$behavior", async ({ apart, rangeStart }) => {
                // The last check reads the prompt from request history, which stores content only when on.
                await patchSettings({ requestHistoryContent: true });
                onTestFinished(() => patchSettings({ requestHistoryContent: false }));
                const chaId = await seedDatedEvents(apart, rangeStart);
                const { terminal } = await job("send", chaId);
                expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
                expect(mains()).toHaveLength(1);
                const entries = (mains()[0].body.messages as { content: string }[]).map(({ content }) => content);
                const expected = datedEntries(apart);
                expect(entries).toEqual(expect.arrayContaining(expected.map((text) => expect.stringContaining(text))));
                expect(entries.join("\n").split(anchor)).toHaveLength(2);
                expect(entries.join("\n").split(rule)).toHaveLength(2);
                if (apart) {
                    expect(entries.slice(-3, -1)).toEqual(expected);
                }

                const reply = (await readChat(chaId)).data.message.at(-1) as Message;
                expect(parseContextReport(reply.generationInfo?.context)?.memory?.items).toContainEqual(
                    expect.objectContaining({ id: "old", lane: "events", verified: true }),
                );
                const history = server.context.requestHistory;
                const [request] = history.list({ chaId, chatId: "k" }).items;
                const logged = JSON.parse(history.get(request.id)!.prompt!);
                expect(logged).toEqual(
                    expect.arrayContaining(
                        expected.map((text) => expect.objectContaining({ content: expect.stringContaining(text) })),
                    ),
                );
            });

            it("returns the anchor in Preview's memory block beside the section that holds the event", async () => {
                const chaId = await seedDatedEvents(true, 0);
                const { terminal } = await job("preview", chaId);
                expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
                if (terminal?.type !== "done") throw new Error("Preview failed");
                const { context, messages, memoryBlock } = terminal.result as GenerationPreviewResult;
                const entries = messages.map(({ content }) => content);
                expect(entries).not.toContainEqual(`<Previous Conversation>${rule}</Previous Conversation>`);
                expect(entries.join("\n").split(rule)).toHaveLength(2);
                expect(entries.join("\n").split(anchor)).toHaveLength(2);
                expect(memoryBlock?.map((index) => entries[index])).toEqual(datedEntries(true));
                expect(parseContextReport(context)?.memory?.items?.map(({ lane }) => lane)).toEqual(["events"]);
                expect(upstream).toEqual([]);
            });
        });

        it("both preview kinds return the selected memory without questions, writer hand-offs, receipts or stored changes", async () => {
            const chaId = await seedCharacter();
            const store = openStore();
            try {
                const storedChat = () => store.readChatSource(chaId, "k");
                const chat = storedChat();
                const stored = (chat.data as { message: Message[] }).message;
                const records = memoryRecords(["promise"], "Remember the promise");
                records.events[0].sources = stored.slice(0, 2).map((message, index) => ({
                    messageId: message.chatId!,
                    index,
                    hash: messageSourceHash(message),
                }));
                writeMemory(store, chaId, "k", { events: records.events });
                const contents = store.memory.readContents(chaId, "k");
                fake.setPendingManual(true);
                for (const kind of ["preview", "previewPrompt"]) {
                    const result = await job(kind, chaId, {}, { answer: () => "generate" });
                    expect(result.terminal?.type, JSON.stringify(result.terminal)).toBe("done");
                    expect(questions(result.events)).toEqual([]);
                    expect(fake.handOffs).toEqual([]);
                    expect(summaries()).toEqual([]);
                    expect(store.memory.readContents(chaId, "k")).toEqual(contents);
                    expect(storedChat()).toEqual(chat);
                    if (result.terminal?.type === "done" && kind === "previewPrompt") {
                        expect(JSON.stringify(result.terminal.result)).toContain("Turn 1:");
                        expect(JSON.stringify(result.terminal.result)).not.toContain("[m:");
                    }
                    if (result.terminal?.type === "done" && kind === "preview") {
                        const value = result.terminal.result as {
                            messages: { content: string }[];
                            context: unknown;
                            memoryBlock: number[];
                        };
                        expect(Object.keys(value).sort()).toEqual(["context", "memoryBlock", "messages"]);
                        const block = value.memoryBlock.map((index) => value.messages[index].content);
                        expect(block.join("\n")).toContain("Turn 1:");
                        expect(JSON.stringify(value.messages)).not.toContain("[m:");
                        const report = parseContextReport(value.context);
                        expect(report?.memory).toMatchObject({
                            kind: "structuredMemory",
                            coverage: "gap",
                            items: [{ id: "promise", kind: "event", lane: "flow", verified: true }],
                        });
                    }
                }
            } finally {
                store.close();
            }
        });

        it("sends edited sources raw with a stale manifest and leaves every stored memory row intact", async () => {
            await patchPreset("modelProfiles", { maxContext: 5000 });
            await patchHypaV3({ structured: { cadence: "manual", windowTurns: 1 } });
            const original = messages;
            const chaId = await seedCharacter({
                messages: [
                    original[0],
                    { ...original[1], data: "Changed first reply" },
                    ...original.slice(2),
                    { chatId: "u3", role: "user", data: "Continue" },
                ],
            });
            const store = openStore();
            try {
                const e = {
                    ...memoryRecords(["old"], "Old summary sentinel").events[0],
                    pinned: true,
                    keyLines: [{ speaker: "C", text: "Old quotation sentinel" }],
                    sources: original
                        .slice(0, 2)
                        .map((m, index) => ({ messageId: m.chatId, index, hash: messageSourceHash(m as Message) })),
                };
                writeMemory(store, chaId, "k", { events: [e] });
                const before = store.memory.readContents(chaId, "k");
                const record = store.memory.readRecord(chaId, "k", "events", "old");
                const result = await job("send", chaId);
                expect(result.terminal?.type, JSON.stringify(result.terminal)).toBe("done");
                const prompt = JSON.stringify(mains()[0].body.messages);
                expect(prompt).toContain("First user");
                expect(prompt).toContain("Changed first reply");
                expect(prompt).not.toContain("Old summary sentinel");
                expect(prompt).not.toContain("Old quotation sentinel");
                const report = (await readChat(chaId)).data.message.at(-1).generationInfo.context;
                expect(parseContextReport(report)?.memory?.excluded).toContainEqual({
                    id: "old",
                    kind: "event",
                    lane: "events",
                    reason: "stale",
                    staleReason: "changed",
                });
                expect(report.memory.items).toEqual([]);
                expect(store.memory.readContents(chaId, "k")).toEqual(before);
                expect(store.memory.readRecord(chaId, "k", "events", "old")).toEqual(record);
                expect(summaries()).toEqual([]);
            } finally {
                store.close();
            }
        });

        it("runs an approved ordinary gap without consuming a marked repair window", async () => {
            const chaId = await seedCharacter();
            state.summaries = Array.from({ length: 24 }, (_, i) =>
                JSON.stringify({
                    title: `New ordinary event ${i}`,
                    summary: `Later ordinary turn ${i}.`,
                    participants: [],
                    storyTime: { text: "" },
                    keyLines: [],
                    stateChanges: [],
                    knowledge: [],
                    relationshipShifts: [],
                    openThreads: { add: [], close: [], transitions: [] },
                }),
            );
            const store = openStore();
            try {
                const original: Message[] = (await readChat(chaId)).data.message;
                const e = {
                    ...memoryRecords(["repair"], "Old event").events[0],
                    rerecord: true,
                    sources: original
                        .slice(0, 2)
                        .map((m, index) => ({ messageId: m.chatId!, index, hash: messageSourceHash(m) })),
                };
                writeMemory(store, chaId, "k", { events: [e] });
                const old = store.memory.readRecord(chaId, "k", "events", "repair")!.data;
                store.applyChanges({
                    chats: [
                        {
                            characterId: chaId,
                            chatId: "k",
                            baseRevision: store.chatRevision(chaId, "k"),
                            ops: [{ op: "setText", id: original[1].chatId!, text: `${original[1].data} Edited.` }],
                        },
                    ],
                });
                const result = await job(
                    "send",
                    chaId,
                    { input: "Continue", userMessageId: "latest" },
                    { answer: () => "generate" },
                );
                expect(result.terminal?.type, JSON.stringify(result.terminal)).toBe("done");
                expect(questions(result.events).map((q) => q.kind)).toEqual(["memoryGap"]);
                const contents = store.memory.readContents(chaId, "k")!;
                const ordinary = contents.events.find(({ title }) => title === "New ordinary event 0");
                expect(ordinary?.status).toBe("active");
                const event = store.memory.readRecord(chaId, "k", "events", ordinary!.id)!.data;
                expect(contents.runs.find(({ id }) => id === event.writerRun)?.result).toBe("recorded");
                const sourceIds = event.sources.map(({ messageId }) => messageId);
                expect(sourceIds).toEqual(expect.arrayContaining(["m2", "m3"]));
                const attemptedIds = contents.runs.flatMap(({ id }) =>
                    store.memory.readRecord(chaId, "k", "runs", id)!.data.window.map((source) => source.messageId),
                );
                for (const id of [original[0].chatId, original[1].chatId]) {
                    expect(attemptedIds).not.toContain(id);
                    expect(sourceIds).not.toContain(id);
                }
                expect(store.memory.readRecord(chaId, "k", "events", "repair")!.data).toEqual(old);
            } finally {
                store.close();
            }
        });

        it("records an approved gap before replying, restores reply temperature and selects the committed records", async () => {
            const chaId = await seedCharacter();
            state.summaries = Array.from({ length: 24 }, (_, i) =>
                JSON.stringify({
                    title: `Recorded promise ${i}`,
                    summary: `Cara promised to return at dawn ${i}.`,
                    participants: [],
                    storyTime: { text: "" },
                    keyLines: [],
                    stateChanges: [],
                    knowledge: [],
                    relationshipShifts: [],
                    openThreads: { add: [], close: [], transitions: [] },
                }),
            );
            const store = openStore();
            try {
                state.onMain = async () => store.memory.readContents(chaId, "k");
                const result = await job(
                    "send",
                    chaId,
                    { input: "Go on", userMessageId: "latest" },
                    { answer: () => "generate" },
                );
                expect(result.terminal?.type, JSON.stringify(result.terminal)).toBe("done");
                expect(questions(result.events)).toEqual([
                    expect.objectContaining({
                        kind: "memoryGap",
                        payload: {
                            gapTokens: expect.any(Number),
                            plannedCalls: expect.any(Number),
                        },
                    }),
                ]);
                expect(questions(result.events)[0].payload.gapTokens).toBeGreaterThan(0);
                expect(summaries().length).toBeGreaterThan(0);
                expect(summaries().every((request) => request.body.temperature === 0)).toBe(true);
                expect(mains()).toHaveLength(1);
                expect(mains()[0].body.temperature).toBe(0.73);
                const contents = store.memory.readContents(chaId, "k")!;
                expect(contents.events.length).toBeGreaterThan(0);
                expect(contents.runs).toHaveLength(summaries().length);
                expect(contents.runs.every((run) => run.result === "recorded")).toBe(true);
                expect(mains()[0].chatAtRequest.events).toHaveLength(contents.events.length);
                const prompt = JSON.stringify(mains()[0].body.messages);
                expect(prompt).toContain("Recorded promise");
                expect(prompt).not.toContain("[m:");
                expect(prompt).not.toContain("Message number 0:");
                expect(prompt).toContain("Message number 23:");
                const reply = (await readChat(chaId)).data.message.at(-1);
                expect(reply.data).toBe("Main reply.");
                expect(reply.generationInfo.context.memory).toMatchObject({
                    kind: "structuredMemory",
                    confirmedThrough: "m23",
                    stages: expect.arrayContaining([{ stage: "gap", reason: "generated" }]),
                });
                // The card must use ids that only exist after the writer commits.
                expect(
                    reply.generationInfo.context.memory.items.some(
                        (item: any) => item.verified && contents.events.some(({ id }) => id === item.id),
                    ),
                ).toBe(true);
            } finally {
                store.close();
            }
        });

        it("ends an unrecorded window quietly and spends the writer start only once across auto-continue rounds", async () => {
            await patchSettings({ autoContinueChat: true });
            const chaId = await seedCharacter();
            state.summaries = ["not valid writer JSON", "not valid writer JSON"];
            state.mainTexts = ["Reply without a period", "Main reply."];
            const result = await job(
                "send",
                chaId,
                { input: "Go on", userMessageId: "latest" },
                { answer: () => "generate" },
            );
            expect(result.terminal?.type, JSON.stringify(result.terminal)).toBe("done");
            expect(questions(result.events).map((question) => question.kind)).toEqual(["memoryGap"]);
            expect(summaries()).toHaveLength(1);
            expect(summaries()[0].body.temperature).toBe(0);
            expect(mains().map((request) => request.body.temperature)).toEqual([0.73, 0.73]);
            const store = openStore();
            try {
                const contents = store.memory.readContents(chaId, "k")!;
                expect(contents.events).toEqual([]);
                expect(contents.runs).toEqual([expect.objectContaining({ result: "failed" })]);
            } finally {
                store.close();
            }
            const reply = (await readChat(chaId)).data.message.at(-1);
            expect(reply.data).toBe("Reply without a periodMain reply.");
            expect(reply.generationInfo.context.memory).toMatchObject({
                kind: "structuredMemory",
                coverage: "gap",
                items: [],
                writer: { state: "failed" },
            });
        });
    });

    it("hands off an edited event on a send with no ordinary window due, but leaves manual cadence waiting", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        try {
            for (const cadence of ["everyK", "manual"]) {
                fake.reset();
                await patchHypaV3({ structured: { cadence, cadenceTurns: 99 } });
                const chaId = await seedCharacter({ messages });
                const store = createResourceStore({
                    file: path.join(rootDir, "save", "data", "resources.sqlite"),
                    kinds: createKindRegistry(DEFAULT_RESOURCE_KINDS),
                });
                try {
                    const event = memoryRecords(["old"]).events[0];
                    event.sources = messages
                        .slice(0, 2)
                        .map((m, index) => ({ messageId: m.chatId, index, hash: messageSourceHash(m as Message) }));
                    writeMemory(store, chaId, "k", { events: [event] });
                    expect(
                        (
                            await batch({
                                chats: [
                                    {
                                        characterId: chaId,
                                        chatId: "k",
                                        baseRevision: (await readChat(chaId)).revision,
                                        ops: [{ op: "setText", id: "a1", text: "Edited first reply" }],
                                    },
                                ],
                            })
                        ).status,
                    ).toBe(200);
                    expect(store.memory.readRecord(chaId, "k", "events", "old")!.data.rerecord).toBe(true);
                    const result = await job("send", chaId, { input: "Continue", userMessageId: "u3" });
                    expect(result.terminal?.type, JSON.stringify(result.terminal)).toBe("done");
                    expect(fake.handOffs, cadence).toHaveLength(cadence === "manual" ? 0 : 1);
                    if (cadence !== "manual")
                        expect(fake.handOffs[0]).toMatchObject({
                            kind: "structuredMemory",
                            confirmedBefore: "u3",
                            chatRef: { chaId, chatId: "k" },
                        });
                    expect(questions(result.events)).toEqual([]);
                    expect(summaries()).toEqual([]);
                    expect(
                        store.memory.readContents(chaId, "k")!.events.map(({ id, status }) => ({ id, status })),
                    ).toEqual([{ id: "old", status: "active" }]);
                } finally {
                    store.close();
                }
            }
        } finally {
            vi.useRealTimers();
        }
    });

    it("sends with unreadable stored event fields without rewriting their rows", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        const store = createResourceStore({
            file: path.join(rootDir, "save", "data", "resources.sqlite"),
            kinds: createKindRegistry(DEFAULT_RESOURCE_KINDS),
        });
        const saved = new DatabaseSync(path.join(rootDir, "save", "data", "resources.sqlite"), { readOnly: true });
        try {
            await patchHypaV3({
                structured: {
                    cadence: "manual",
                    windowTurns: 1,
                    laneSplit: "manual",
                    laneTargets: { flow: 1000, pages: 0, events: 1000, evidence: 1000, threads: 0 },
                },
            });
            const chaId = await seedCharacter({ messages });
            const events = [
                { field: "summary", value: null },
                { field: "knowledge", value: {} },
                { field: "sources", value: 7 },
                { field: "keyLines", value: null },
                { field: "participants", value: {} },
            ].map(({ field, value }) => ({
                ...memoryRecords([`${chaId}-${field}`], "Unreadable stored event").events[0],
                sources: messages.slice(0, 2).map((message, index) => ({
                    messageId: message.chatId,
                    index,
                    hash: messageSourceHash(message as Message),
                })),
                [field]: value,
            }));
            writeMemory(store, chaId, "k", { events });
            const rows = () =>
                saved
                    .prepare("SELECT data FROM memory_events WHERE id IN (SELECT value FROM json_each(?)) ORDER BY seq")
                    .all(JSON.stringify(events.map(({ id }) => id)));
            const before = rows();
            expect(before).toHaveLength(5);
            const result = await job("send", chaId, { input: "Continue", userMessageId: "u3" });
            expect(result.terminal?.type, JSON.stringify(result.terminal)).toBe("done");
            expect(mains()).toHaveLength(1);
            expect(summaries()).toEqual([]);
            expect(questions(result.events)).toEqual([]);
            expect(JSON.stringify(mains()[0].body.messages)).not.toContain("Unreadable stored event");
            expect((await readChat(chaId)).data.message.at(-1).data).toBe("Main reply.");
            expect(rows()).toEqual(before);
        } finally {
            saved.close();
            store.close();
            vi.useRealTimers();
        }
    });

    it("hands off due input jobs and pending manual starts, but no idle, preview or service-free job", async () => {
        for (const row of [
            { kind: "send", cadence: "everyTurn", manual: false, count: 1 },
            { kind: "send", cadence: "everyK", manual: false, count: 0 },
            { kind: "send", cadence: "everyK", manual: true, count: 1 },
            { kind: "preview", cadence: "everyTurn", manual: true, count: 0 },
            { kind: "previewPrompt", cadence: "everyTurn", manual: true, count: 0 },
        ]) {
            fake.reset();
            fake.setPendingManual(row.manual);
            await patchHypaV3({ structured: { cadence: row.cadence, cadenceTurns: 3 } });
            const chaId = await seedCharacter({ messages });
            const result = await job(
                row.kind,
                chaId,
                row.kind === "send" ? { input: "Confirm both", userMessageId: "u3" } : {},
            );
            expect(result.terminal?.type, JSON.stringify({ row, ...result })).toBe("done");
            expect(fake.handOffs, JSON.stringify(row)).toHaveLength(row.count);
            if (row.count)
                expect(fake.handOffs[0]).toMatchObject({
                    kind: "structuredMemory",
                    confirmedBefore: "u3",
                    chatRef: { chaId, chatId: "k" },
                });
            expect(questions(result.events)).toEqual([]);
            expect(summaries()).toEqual([]);
        }
        // The same selection must work even when no task service was installed.
        use(blockingStack);
        try {
            await patchSettings({ ...defaultMemorySettings, memoryAlgorithmType: "structuredMemory" });
            const chaId = await seedCharacter({ messages });
            const result = await job("send", chaId, { input: "Confirm both", userMessageId: "u3" });
            expect(result.terminal?.type, JSON.stringify(result.terminal)).toBe("done");
            expect(fake.handOffs).toEqual([]);
            expect(summaries()).toEqual([]);
        } finally {
            await patchSettings({ memoryAlgorithmType: "none" });
            use(stack);
        }
    });

    it("hands off despite a Plugin memory slot or an applicable request trigger", async () => {
        const profiles = await single("modelProfiles");
        const added = await batch({
            ops: [
                {
                    kind: "modelProfiles",
                    id: "main",
                    baseRevision: profiles.revision,
                    data: [
                        ...profiles.data,
                        {
                            ...profiles.data[0],
                            id: "structured-plugin",
                            name: "Plugin memory",
                            customAPIFormat: LLMFormat.Plugin,
                            currentPluginProvider: "prov",
                        },
                    ],
                },
            ],
        });
        expect(added.status).toBe(200);
        try {
            for (const plugin of [true, false]) {
                fake.reset();
                await patchPreset("modelPresets", {
                    seperateModelsForAxModels: plugin,
                    auxSlots: plugin ? { memory: { profileId: "structured-plugin" } } : {},
                });
                const chaId = await seedCharacter({
                    messages,
                    extra: plugin
                        ? {}
                        : {
                              lowLevelAccess: true,
                              triggerscript: [
                                  {
                                      comment: "request",
                                      type: "request",
                                      conditions: [],
                                      lowLevelAccess: true,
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
                const result = await job("send", chaId, { input: "Confirm both", userMessageId: "u3" });
                expect(result.terminal?.type, JSON.stringify(result.terminal)).toBe("done");
                expect(fake.handOffs).toHaveLength(1);
                expect(fake.handOffs[0]).toMatchObject({ kind: "structuredMemory", confirmedBefore: "u3" });
                expect(summaries()).toEqual([]);
                expect(result.events.filter((entry) => entry.type === "callback")).toEqual([]);
            }
        } finally {
            await patchPreset("modelPresets", { seperateModelsForAxModels: false, auxSlots: {} });
        }
    });

    it("captures confirmation before output triggers and before an older reply being continued", async () => {
        const chaId = await seedCharacter({
            messages,
            extra: {
                lowLevelAccess: true,
                triggerscript: [
                    {
                        comment: "Append user after reply",
                        type: "output",
                        conditions: [],
                        lowLevelAccess: true,
                        effect: [
                            {
                                type: "v2Impersonate",
                                indent: 0,
                                role: "user",
                                value: "Trigger user",
                                valueType: "value",
                            },
                        ],
                    },
                ],
            },
        });
        const sent = await job("send", chaId, { input: "Real user", userMessageId: "u3" });
        expect(sent.terminal?.type, JSON.stringify(sent.terminal)).toBe("done");
        expect((await readChat(chaId)).data.message.at(-1)).toMatchObject({ role: "user", data: "Trigger user" });
        expect(fake.handOffs).toHaveLength(1);
        expect(fake.handOffs[0]).toMatchObject({ kind: "structuredMemory", confirmedBefore: "u3" });
        fake.reset();
        const older = await seedCharacter({
            messages: [
                ...messages,
                { chatId: "u3", role: "user", data: "Third user" },
                { chatId: "a3", role: "char", data: "Third reply" },
            ],
        });
        const continued = await job("continue", older, { continueMessageId: "a2" });
        expect(continued.terminal?.type, JSON.stringify(continued.terminal)).toBe("done");
        expect(fake.handOffs).toHaveLength(1);
        expect(fake.handOffs[0]).toMatchObject({ kind: "structuredMemory", confirmedBefore: "a2" });
    });
});
