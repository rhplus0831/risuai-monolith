// @vitest-environment node
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { CONTEXT_MEMORY_EXCLUDED, parseContextReport } from "../../../shared/contextReport.ts";
import type { Message } from "../../../shared/database.ts";
import { createHypaV3Preset } from "../../../shared/hypaV3Presets.ts";
import { insertDynamicSlotBeforeLastTurn } from "../../../shared/prompt.ts";
import type { OpenAIChat } from "../../../shared/openai.ts";
import { resolveModelInfo } from "../../../shared/llm/models.ts";
import { loadJobScope, scopeChat } from "../jobs/jobScope.ts";
import { assemblePrompt, type AssemblyMemoryJob } from "../prompt/assemble.ts";
import { createVectorCache } from "../data/vectorCache.ts";
import { createEmbeddings } from "../prompt/embeddings.ts";
import { greetingSourceHash, messageSourceHash } from "../data/memoryStore.ts";
import type { MemoryEvent } from "../../../shared/structuredMemory.ts";
import { createResourceStore } from "../data/resourceStore.ts";
import { createKindRegistry, DEFAULT_RESOURCE_KINDS } from "../data/kinds.ts";
import type { PlacementOptions } from "../prompt/memory/structured/placement.ts";
import { readMemoryRecords, type MemoryRecords } from "../prompt/memory/structured/step.ts";
import { memoryRecords } from "./memoryFixtures.ts";
import {
    type Entry,
    type Options,
    CHAT_CARD,
    contextAssembly,
    countPromptTokens,
    selectOnlyJob,
    fiveMessages,
} from "./assembleHarness.ts";

// The report `assemblePrompt` writes into `generationInfo.context` for structured memory selection.

afterEach(() => {
    vi.restoreAllMocks();
});

const rule =
    "These records are authoritative for the past, and the scene for the present; recent messages win over both.";

describe("the context report", () => {
    describe("structured memory selection", () => {
        /** Storage and job I/O only; the selector, card builder and report writer stay real. */
        function structuredAssembly(
            options: Options & {
                records?: MemoryRecords;
                settings?: Record<string, unknown>;
                useDynamicSlot?: boolean;
                preview?: boolean;
                gapConfirmTokens?: number;
                placement?: PlacementOptions;
            },
        ) {
            const records = options.records ?? selectOnlyJob.structuredMemory.records();
            const preset = createHypaV3Preset(
                "Structured",
                {
                    budgetMode: "ratio",
                    memoryTokensRatio: 0.5,
                    gapConfirmTokens: options.gapConfirmTokens ?? 0,
                    structured: {
                        windowTurns: 1,
                        laneSplit: "manual",
                        laneTargets: { pages: 0, events: 0, evidence: 0, threads: 300 },
                        ...options.settings,
                    },
                },
                "structured-test",
            );
            const confirmGap = vi.fn(async () => "continue" as const);
            const recordGap = vi.fn(async () => 0);
            const vectorInput: AssemblyMemoryJob["vectorInput"] = (sourceGeneration) => ({
                sourceGeneration,
                chatRef: { chaId: "counter", chatId: "k" },
                epoch: "epoch",
                admittedRevision: "revision",
                speakerId: "counter",
                binding: { presetId: null, modelPresetId: null, personaId: null },
                effective: { presetId: "preset", modelPresetId: "model", fromChain: false },
                maxContext: options.maxContext ?? 400,
                maxResponse: 10,
                settingsFingerprint: "settings",
                tokenPolicy: {
                    chatAdditionalTokens: 3,
                    useName: "noName",
                    mainModel: resolveModelInfo("gpt4o"),
                    supportsInlayImage: false,
                    tokenizer: {
                        aiModel: "gpt4o",
                        currentPluginProvider: "",
                        model: resolveModelInfo("gpt4o"),
                        pluginTokenizer: "",
                        customTokenizer: "",
                        googleClaudeTokenizing: false,
                        useTokenizerCaching: false,
                    },
                },
            });
            const job: AssemblyMemoryJob = {
                ...selectOnlyJob,
                preview: options.preview ?? false,
                input: !options.preview,
                sourceGeneration: () => 1,
                vectorInput,
                confirmGap,
                structuredMemory: {
                    records: () => records,
                    recordGap,
                    taskInput: (sourceGeneration, confirmedBefore) => ({
                        ...vectorInput(sourceGeneration),
                        kind: "structuredMemory",
                        confirmedBefore,
                    }),
                    ...(options.placement ? { placement: options.placement } : {}),
                },
            };
            const wantDynamic = options.useDynamicSlot ?? options.template != null;
            const template =
                options.template != null && wantDynamic
                    ? insertDynamicSlotBeforeLastTurn(options.template)
                    : options.template;
            const assembly = contextAssembly({
                ...options,
                template,
                hypaV3: true,
                memoryMode: options.memoryMode ?? "structuredMemory",
                memoryJob: job,
                db: {
                    preferDynamicSlot: wantDynamic,
                    ...options.db,
                    hypaV3Presets: [preset],
                    hypaV3PresetId: preset.id,
                },
            });
            return { ...assembly, confirmGap, recordGap, records };
        }
        const event = (id: string, ids: string[], patch: Partial<MemoryEvent> = {}): MemoryEvent => ({
            ...memoryRecords([id], id).events[0],
            createdRevision: 1,
            sources: ids.map((messageId, index) => ({ messageId, index, hash: "stored-source-hash" })),
            ...patch,
        });
        const stored = (events: MemoryEvent[], threads: MemoryRecords["threads"] = []): MemoryRecords => ({
            events,
            threads,
            pages: [],
            stage: [],
            runs: [],
            paused: false,
        });
        /** `records` with each event's sources anchored to `messages` as they stand. */
        const anchored = (records: MemoryRecords, messages: readonly Entry[]): MemoryRecords => ({
            ...records,
            events: records.events.map((entry) => ({
                ...entry,
                sources: entry.sources.map(({ messageId }) => {
                    const index = messages.findIndex(({ chatId }) => chatId === messageId);
                    return { messageId, index, hash: messageSourceHash({ role: "user", ...messages[index] }) };
                }),
            })),
        });
        const rawIds = (formated: OpenAIChat[]) =>
            formated.flatMap(({ memo }) => (memo && memo !== "supaMemory" ? [memo] : []));

        it("carries the events decision and verified character slots into the job context report", async () => {
            const ada = memoryRecords(["Ada"]).pages[0];
            ada.type = "character";
            ada.contextMode = "auto";
            ada.entries = [
                {
                    id: "e-key",
                    slot: "inventory",
                    label: "Bronze key",
                    text: "A bronze key",
                    locked: false,
                    updatedAt: 1,
                    provenance: [],
                    sources: [],
                },
            ];
            const records = anchored(stored([event("past", ["m1", "m2"])]), fiveMessages);
            records.pages = [ada];
            const { report } = await structuredAssembly({
                records,
                messages: fiveMessages,
                maxContext: 10000,
                embeddings: modeTestEmbeddings(),
                db: { hypaModel: "MiniLM" },
                settings: {
                    flowEvents: 0,
                    laneTargets: { flow: 0, pages: 1000, events: 1000, evidence: 0, threads: 0 },
                },
                template: [{ type: "memory" }, CHAT_CARD],
            }).run();
            expect(report.memory?.eventsStatus).toBe("open");
            const item = report.memory?.items?.find(({ id, kind }) => id === "Ada" && kind === "page");
            expect(item).toMatchObject({ lane: "pages", verified: true });
            expect(item?.slots).toEqual({
                included: ["inventory"],
                omitted: {
                    identity: "empty",
                    currentState: "empty",
                    condition: "empty",
                    abilities: "empty",
                    relationships: "empty",
                    goals: "empty",
                    openContinuity: "empty",
                },
            });
        });

        it("keeps the static prefix and older history byte-identical when default volatile memory changes", async () => {
            const [scene, related] = memoryRecords(["scene", "related"]).pages;
            Object.assign(scene, { type: "scene", title: "Scene one", contextMode: "always", participants: [] });
            scene.sections[0].heading = "place";
            scene.sections[0].body = "The first courtyard";
            related.sections[0].heading = "overview";
            const records = anchored(
                stored(
                    [
                        event("past", ["m1", "m2"], {
                            storyTime: { text: "Dawn", date: { year: 2025, month: 4, day: 1 } },
                        }),
                    ],
                    [{ id: "open", title: "First task", who: [], state: "open" }],
                ),
                fiveMessages,
            );
            records.pages = [scene, related];
            const assembly = structuredAssembly({
                records,
                messages: fiveMessages,
                maxContext: 10000,
                embeddings: modeTestEmbeddings(),
                character: { desc: "Unchanging description" },
                db: { hypaModel: "MiniLM", mainPrompt: "Unchanging system" },
                settings: {
                    requiredCap: 1200,
                    laneTargets: { flow: 1500, pages: 1000, events: 0, evidence: 0, threads: 500 },
                },
                template: [
                    { type: "plain", type2: "main", role: "system", text: "Unchanging system" },
                    { type: "description" },
                    { type: "memory" },
                    CHAT_CARD,
                ],
            });
            const first = await assembly.run();
            scene.title = "Scene two";
            scene.sections[0].body = "The second courtyard";
            related.sections[0].body = "Related fact changed";
            records.events[0].summary = "A different event summary";
            records.events[0].storyTime.date = { year: 2025, month: 4, day: 2 };
            records.threads[0].title = "Second task";
            const second = await assembly.run();
            // The changing card is the suffix immediately before the latest user. Everything before it is cacheable.
            const prefix = (result: typeof first) => JSON.stringify(result.formated.slice(0, -2));
            expect(prefix(second)).toBe(prefix(first));
            expect(prefix(first)).toContain("Unchanging system");
            expect(prefix(first)).toContain("Unchanging description");
            expect(prefix(first)).toContain(fiveMessages[3].data);
            expect(first.texts.at(-2)).toContain(rule);
            expect(second.texts.at(-2)).toContain(rule);
            expect(first.texts.at(-1)).toBe(fiveMessages[4].data);
            expect(second.texts.at(-1)).toBe(first.texts.at(-1));
            for (const text of ["Scene one", "2025-04-01", "First task"]) expect(first.texts.at(-2)).toContain(text);
            for (const text of [
                "Scene two",
                "2025-04-02",
                "A different event summary",
                "Related fact changed",
                "Second task",
            ])
                expect(second.texts.at(-2)).toContain(text);
            expect(second.texts.at(-2)).not.toBe(first.texts.at(-2));
            expect(second.report.memory?.items).toEqual(
                expect.arrayContaining([
                    expect.objectContaining({ lane: "required", verified: true }),
                    expect.objectContaining({ lane: "flow", verified: true }),
                    expect.objectContaining({ lane: "pages", verified: true }),
                    expect.objectContaining({ lane: "threads", verified: true }),
                ]),
            );
        });

        it("preserves the automatic cache prefix across systemized turns and cloning editRequest hooks", async () => {
            for (const cloneEntries of [false, true]) {
                const records = stored([], [{ id: "open", title: "Find the key", who: [], state: "open" }]);
                const assembly = structuredAssembly({
                    messages: fiveMessages,
                    greeting: "",
                    records,
                    maxContext: 10000,
                    settings: { windowTurns: 10 },
                    db: { automaticCachePoint: true },
                    promptSettings: { sendChatAsSystem: true, trimStartNewChat: true },
                    template: [
                        { type: "plain", type2: "main", role: "system", text: "Stable instructions" },
                        { type: "memory" },
                        { type: "plain", type2: "normal", role: "system", text: "Before history" },
                        CHAT_CARD,
                    ],
                    editRequest: cloneEntries ? (entries) => entries.map((entry) => ({ ...entry })) : undefined,
                });
                const first = await assembly.run();
                assembly.chat.message.push(
                    { chatId: "m6", role: "char", data: "The next reply" },
                    { chatId: "m7", role: "user", data: "The next question" },
                );
                records.threads[0].title = "Open the gate";
                const second = await assembly.run();
                for (const [result, history, markers, task] of [
                    [first, fiveMessages, [0, 2, 3, 4], "Find the key"],
                    [second, assembly.chat.message, [0, 4, 5, 6], "Open the gate"],
                ] as const) {
                    // Without long-term items, no empty memory card splits the leading static cards; rule leads volatile.
                    expect(result.texts[0]).toBe("Stable instructions\n\nBefore history");
                    expect(result.texts.slice(1, -2)).toEqual(
                        history
                            .slice(0, -1)
                            .map((entry) => `${entry.role === "char" ? "assistant" : "user"}: ${entry.data}`),
                    );
                    expect(result.texts.at(-2)).toContain(rule);
                    expect(result.texts.at(-2)).toContain(task);
                    expect(result.texts.at(-1)).toBe(`user: ${history.at(-1)!.data}`);
                    expect(result.formated.flatMap((entry, index) => (entry.cachePoint ? [index] : []))).toEqual(
                        markers,
                    );
                    expect(result.report.history).toMatchObject({ total: history.length, kept: history.length });
                }
                // m4 is the oldest history boundary still marked on the second turn.
                const prefix = (entries: OpenAIChat[]) =>
                    entries.slice(0, 5).map(({ role, content }) => ({ role, content }));
                expect(prefix(second.formated)).toEqual(prefix(first.formated));
                expect(first.texts.at(-2)).not.toBe(second.texts.at(-2));
                // Even without automatic markers, the latest user and section boundaries stay separate.
                assembly.host.db.automaticCachePoint = false;
                const unmarked = await assembly.run();
                expect(unmarked.texts[0]).toBe("Stable instructions\n\nBefore history");
                expect(unmarked.texts.slice(1, -2).join("\n\n")).toBe(
                    assembly.chat.message
                        .slice(0, -1)
                        .map((entry) => `${entry.role === "char" ? "assistant" : "user"}: ${entry.data}`)
                        .join("\n\n"),
                );
                expect(unmarked.texts.at(-2)).toContain("Open the gate");
                expect(unmarked.texts.at(-1)).toBe("user: The next question");
                expect(unmarked.formated.some((entry) => entry.cachePoint)).toBe(false);
            }
        });

        it("keeps the complete joined card at the memory template slot when volatile placement is explicitly disabled", async () => {
            const [scene] = memoryRecords(["scene"], "The courtyard").pages;
            Object.assign(scene, { type: "scene", contextMode: "always", participants: [] });
            const records = anchored(
                stored(
                    [
                        event("past", ["m1", "m2"], {
                            storyTime: { text: "Dawn", date: { year: 2025, month: 4, day: 3 } },
                        }),
                    ],
                    [{ id: "open", title: "Find the key", who: [], state: "open" }],
                ),
                fiveMessages,
            );
            records.pages = [scene];
            const result = await structuredAssembly({
                records,
                messages: fiveMessages,
                maxContext: 4000,
                useDynamicSlot: false,
                template: [
                    { type: "memory" },
                    { type: "plain", type2: "normal", role: "user", text: "After memory" },
                    CHAT_CARD,
                ],
            }).run();
            for (const text of [rule, "2025-04-03", "The courtyard", "Turn 1:", "Find the key"])
                expect(result.texts[0]).toContain(text);
            expect(result.texts[1]).toBe("After memory");
            expect(result.texts.at(-2)).toBe(fiveMessages[3].data);
            expect(result.texts.at(-1)).toBe(fiveMessages[4].data);
            expect(result.memoryBlock).toEqual([0]);
        });

        it("omits the recorded greeting from the assembled prompt before and after a greeting swipe", async () => {
            const greeting = "ORIGINAL_GREETING_SENTINEL";
            const swiped = "SWIPED_GREETING_SENTINEL";
            const messages: Entry[] = [
                { chatId: "a0", role: "char", data: "Old reply" },
                { chatId: "a1", role: "char", data: "Recent reply" },
                { chatId: "u1", role: "user", data: "Next question" },
            ];
            const first = event("first", ["a0"], { greeting: { fmIndex: -1, hash: greetingSourceHash(greeting) } });
            const assembly = structuredAssembly({
                messages,
                greeting,
                character: { alternateGreetings: [swiped] },
                records: anchored(stored([first]), messages),
                maxContext: 4000,
                settings: { flowEvents: 1, laneTargets: { flow: 1000, pages: 0, events: 0, evidence: 0, threads: 0 } },
            });
            for (const fmIndex of [-1, 0]) {
                assembly.chat.fmIndex = fmIndex;
                const { formated } = await assembly.run();
                const prompt = formated.map(({ content }) => content).join("\n");
                expect(prompt).not.toContain(greeting);
                expect(prompt).not.toContain(swiped);
                expect(prompt).toContain("Recent reply");
                expect(prompt).toContain("Next question");
                expect(prompt).toContain(first.summary);
            }
        });

        function modeTestEmbeddings() {
            const cache = createVectorCache({ file: ":memory:", now: () => 0 });
            onTestFinished(() => cache.close());
            const embeddings = createEmbeddings({
                cache,
                transformers: {
                    runEmbedding: async (texts) => texts.map(() => new Float32Array([1, 0])),
                    runImageCaption: async () => "",
                    runTextGeneration: async () => "",
                    dispose: async () => {},
                },
            }).forJob({
                db: { hypaModel: "MiniLM" } as never,
                supaMemoryKey: "",
                signal: new AbortController().signal,
            });
            return embeddings;
        }

        it("uses each chat's explicit mode and runs no memory when memoryMode is unset", async () => {
            const assembly = structuredAssembly({
                messages: [{ chatId: "u", data: "Hello" }],
                maxContext: 2000,
                settings: { cadence: "manual" },
                embeddings: modeTestEmbeddings(),
            });
            const chats = [
                {
                    ...structuredClone(assembly.chat),
                    id: "structured",
                    memoryEnabled: true,
                    memoryMode: "structuredMemory" as const,
                },
                {
                    ...structuredClone(assembly.chat),
                    id: "hypa",
                    memoryEnabled: true,
                    memoryMode: "hypaV3" as const,
                },
                { ...structuredClone(assembly.chat), id: "unset", memoryEnabled: true, memoryMode: undefined },
            ];
            for (const [index, expected] of ["structuredMemory", "hypaV3", undefined].entries()) {
                assembly.host.chat = () => chats[index];
                assembly.host.chatRef = { chaId: "counter", chatId: chats[index].id };
                const { report } = await assembly.run();
                expect(report.memory?.kind, chats[index].id).toBe(expected);
            }
        });

        it.each(["hypaV3", "structuredMemory"] as const)(
            "reports each chat's preset budget under %s for the same character",
            async (memoryMode) => {
                const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
                const store = createResourceStore({ file: ":memory:", kinds });
                try {
                    const first = (name: string) =>
                        (store.get(kinds.get(name)!, "main")!.data as { id: string }[])[0].id;
                    const binding = {
                        presetId: first("presets"),
                        modelPresetId: first("modelPresets"),
                        personaId: first("personas"),
                    };
                    const kind = kinds.get("hypaV3Presets")!;
                    const record = store.get(kind, "main")!;
                    store.put(
                        kind,
                        "main",
                        {
                            items: [100, 300].map((memoryBudgetTokens) =>
                                createHypaV3Preset(
                                    String(memoryBudgetTokens),
                                    {
                                        budgetMode: "tokens",
                                        memoryBudgetTokens,
                                        lookaheadHeadroomTokens: 0,
                                        extraSummarizationTokens: 0,
                                        similarMemoryRatio: 0,
                                    },
                                    `memory-${memoryBudgetTokens}`,
                                ),
                            ),
                            selectedId: "memory-100",
                        },
                        record.revision,
                    );
                    store.put(
                        kinds.get("characters")!,
                        "counter",
                        { chaId: "counter", type: "character", name: "Counter", firstMessage: "Hi!", supaMemory: true },
                        null,
                    );
                    for (const budget of [100, 300]) {
                        const chatId = `chat-${budget}`;
                        store.applyChanges({
                            chats: [
                                {
                                    characterId: "counter",
                                    chatId,
                                    baseRevision: null,
                                    ops: [
                                        {
                                            op: "create",
                                            chat: {
                                                id: chatId,
                                                message: [{ chatId: "u1", role: "user", data: "Hello" }],
                                                promptPresetId: binding.presetId,
                                                modelPresetId: binding.modelPresetId,
                                                bindedPersona: binding.personaId,
                                                memoryMode,
                                                memoryEnabled: true,
                                                memoryPresetId: `memory-${budget}`,
                                            },
                                        },
                                    ],
                                },
                            ],
                        });
                        const scope = loadJobScope(store, kinds, {
                            characterId: "counter",
                            chatId,
                            ...binding,
                            input: "",
                            chatRevision: store.chatRevision("counter", chatId)!,
                        });
                        const assembly = structuredAssembly({ messages: [], maxContext: 1000, preview: true });
                        // Use the job's resolved memory settings with the existing deterministic assembly host.
                        Object.assign(assembly.host.db, {
                            hypaV3Presets: scope.db.hypaV3Presets,
                            hypaV3PresetId: scope.db.hypaV3PresetId,
                        });
                        assembly.host.chat = () => scopeChat(scope)!;
                        assembly.host.chatRef = { chaId: "counter", chatId };
                        const { report } = await assembly.run();
                        expect(report.memory).toMatchObject({ kind: memoryMode, budget });
                    }
                    expect(store.get(kind, "main")!.data).toHaveProperty("selectedId", "memory-100");
                } finally {
                    store.close();
                }
            },
        );

        it("holds a Structured-mode send for adoption of its stored HypaV3 summaries", async () => {
            const assembly = structuredAssembly({
                messages: [{ chatId: "u", data: "Hello" }],
                maxContext: 2000,
                embeddings: modeTestEmbeddings(),
            });
            assembly.chat.memoryMode = "structuredMemory";
            assembly.chat.hypaV3Data = { summaries: [{ text: "Earlier journey", chatMemos: [], isImportant: false }] };
            const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
            const store = createResourceStore({ file: ":memory:", kinds });
            try {
                store.applyChanges({
                    ops: [
                        {
                            kind: kinds.get("characters")!,
                            id: "counter",
                            baseRevision: null,
                            data: { chaId: "counter" },
                        },
                    ],
                    chats: [
                        {
                            characterId: "counter",
                            chatId: "k",
                            baseRevision: null,
                            ops: [{ op: "create", chat: assembly.chat }],
                        },
                    ],
                });
                assembly.host.memoryJob.structuredMemory.records = () => readMemoryRecords(store, "counter", "k");
                const result = await assembly.run();
                expect(result.generationInfo.memory).toMatchObject({
                    state: "notAutomatic",
                    reason: "awaitingAdoption",
                });
                expect(result.report.memory?.kind).toBe("structuredMemory");
                expect(assembly.recordGap).not.toHaveBeenCalled();
                expect(store.chatMeta("counter", "k")!.data.hypaV3Data).toEqual(assembly.chat.hypaV3Data);
                expect(store.memory.readContents("counter", "k")!.events).toEqual([]);
            } finally {
                store.close();
            }
        });

        function reminderHistory(recordedReplies: number) {
            const replies = Array.from({ length: recordedReplies }, (_, i) => ({
                chatId: `reply-${i + 1}`,
                role: "char" as const,
                data: "Still waiting.",
            }));
            const messages: Entry[] = [
                { chatId: "offer", role: "user", data: "Find the key." },
                ...replies,
                { chatId: "extra", role: "char", data: "Another day passes." },
            ];
            const records = anchored(
                stored(
                    [
                        event("opening", ["offer"]),
                        event(
                            "journal",
                            replies.map(({ chatId }) => chatId),
                            { status: "retracted" },
                        ),
                        // This event has a source but its stored body is unreadable.
                        event("damaged", ["extra"], { knowledge: null as unknown as MemoryEvent["knowledge"] }),
                    ],
                    [{ id: "key", title: "Find the key", who: [], state: "open", openedBy: "opening" }],
                ),
                messages,
            );
            return { messages, records, maxContext: 4000 };
        }

        it.each([
            { job: "send", preview: false },
            { job: "preview", preview: true },
        ])("reports the due reminder at ten recorded replies in a $job", async ({ preview }) => {
            const { report } = await structuredAssembly({ ...reminderHistory(10), preview }).run();
            expect(report.memory).toMatchObject({ quietThreads: [{ id: "key", turns: 10 }], quietTotal: 1 });
        });

        it("omits both reminder fields when only nine replies are recorded", async () => {
            const { report } = await structuredAssembly(reminderHistory(9)).run();
            expect(report.memory?.kind).toBe("structuredMemory");
            expect(report.memory).not.toHaveProperty("quietThreads");
            expect(report.memory).not.toHaveProperty("quietTotal");
        });

        it("reports the reminders found by the selection after a gap recording", async () => {
            let records = stored([]);
            const assembly = structuredAssembly({
                messages: fiveMessages,
                maxContext: 150,
                settings: { threadReminderTurns: 1 },
            });
            const job = assembly.host.memoryJob;
            job.confirmGap = async () => "generate";
            job.structuredMemory.records = () => records;
            assembly.recordGap.mockImplementation(async () => {
                records = anchored(
                    stored(
                        [event("opening", ["m1", "m2"]), event("later", ["m3", "m4"])],
                        [{ id: "key", title: "Find the key", who: [], state: "open", openedBy: "opening" }],
                    ),
                    fiveMessages,
                );
                return 1;
            });
            const { report } = await assembly.run();
            expect(report.memory).toMatchObject({ quietThreads: [{ id: "key", turns: 1 }], quietTotal: 1 });
        });

        it("sends summaries for events outside the raw window and reports them as included timeline items with events closed", async () => {
            const messages: Entry[] = [
                { chatId: "a1", role: "char", data: "The gate opens for Ada." },
                { chatId: "a2", role: "char", data: "Ben promises to return." },
                { chatId: "u3", role: "user", data: "Continue." },
                { chatId: "a3", role: "char", data: "They wait together." },
                { chatId: "u4", role: "user", data: "What happens next?" },
            ];
            const records = anchored(
                stored([
                    event("gate", ["a1"], {
                        title: "Gate opened",
                        summary: "Ada entered the courtyard.",
                        storyTime: { text: "Dawn" },
                    }),
                    event("promise", ["a2"], {
                        title: "Promise",
                        summary: "Ben agreed to return by sunset.",
                        storyTime: { text: "Noon" },
                    }),
                    event("waiting", ["a3"], { title: "Waiting", summary: "This stays in raw history." }),
                ]),
                messages,
            );
            const result = await structuredAssembly({
                records,
                messages,
                greeting: "",
                maxContext: 6000,
                template: [{ type: "memory" }, CHAT_CARD],
                settings: { flowEvents: 1, laneTargets: { flow: 1500, pages: 0, events: 0, evidence: 0, threads: 0 } },
            }).run();
            expect(rawIds(result.formated)).toEqual(["u3", "a3", "u4"]);
            const card = result.texts.at(-2)!;
            expect(card).toContain(
                "Recent events (oldest first; the last ones may already be in the messages below):\nTurn 1: (Dawn) Gate opened: Ada entered the courtyard.\nTurn 2: (Noon) Promise: Ben agreed to return by sunset.\nTurn 3: Waiting",
            );
            expect(card).not.toContain("This stays in raw history.");
            expect(
                result.report.memory?.items?.map(({ id, lane, reason, verified }) => ({ id, lane, reason, verified })),
            ).toEqual([
                { id: "promise", lane: "flow", reason: "timeline", verified: true },
                { id: "gate", lane: "flow", reason: "timeline", verified: true },
                { id: "waiting", lane: "flow", reason: "recent", verified: true },
            ]);
            // A raw-window title retains its per-lane exclusion; neither full line counts as excluded.
            expect(result.report.memory?.excluded).toEqual([
                { id: "waiting", kind: "event", lane: "events", reason: "not-relevant" },
            ]);
            expect(result.report.memory?.excludedTotal).toBe(1);
        });

        it("keeps stale sources raw in sends and reports their reasons without quoting or changing stored events", async () => {
            const dir = mkdtempSync(path.join(os.tmpdir(), "stale-memory-"));
            const cache = createVectorCache({ file: path.join(dir, "vectors.sqlite"), now: () => 1000 });
            onTestFinished(() => {
                cache.close();
                rmSync(dir, { recursive: true, force: true });
            });
            const embeddings = createEmbeddings({
                cache,
                transformers: {
                    runEmbedding: async (texts) => texts.map(() => new Float32Array([1, 0])),
                    runImageCaption: async () => "",
                    runTextGeneration: async () => "",
                    dispose: async () => {},
                },
            }).forJob({
                db: { hypaModel: "MiniLM" } as never,
                supaMemoryKey: "",
                signal: new AbortController().signal,
            });
            const messages: (Entry & Pick<Message, "role">)[] = [
                { chatId: "u1", role: "user", data: "Open the gate" },
                { chatId: "a1", role: "char", data: "The gate opens" },
                { chatId: "u2", role: "user", data: "Continue" },
                { chatId: "a2", role: "char", data: "Newest reply" },
                { chatId: "u3", role: "user", data: "Now" },
            ];
            const original = event("gate", [], {
                pinned: true,
                grade: 9,
                summary: "OLD SUMMARY SENTINEL",
                keyLines: [{ speaker: "C", text: "OLD QUOTE SENTINEL" }],
                sources: messages
                    .slice(0, 2)
                    .map((m, index) => ({ messageId: m.chatId!, index, hash: messageSourceHash(m) })),
            });
            const records = stored([original]);
            const before = structuredClone(records);
            const [u, a, ...tail] = messages;
            for (const row of [
                { reason: "changed", messages: [u, { ...a, data: "The gate is shut" }, ...tail] },
                { reason: "missing", messages: [u, ...tail] },
                {
                    reason: "inserted",
                    messages: [u, { chatId: "new", role: "user" as const, data: "Wait" }, a, ...tail],
                },
                { reason: "moved", messages: [a, u, ...tail] },
            ]) {
                const assembly = structuredAssembly({
                    records,
                    messages: row.messages,
                    embeddings,
                    db: { hypaModel: "MiniLM" },
                    maxContext: 6000,
                    settings: { laneTargets: { pages: 0, events: 500, evidence: 500, threads: 0 } },
                });
                const result = await assembly.run();
                expect(rawIds(result.formated), row.reason).toEqual(row.messages.map((m) => m.chatId));
                expect(result.report.memory?.items, row.reason).toEqual([]);
                expect(result.report.memory?.excluded, row.reason).toEqual([
                    { id: "gate", kind: "event", lane: "events", reason: "stale", staleReason: row.reason },
                ]);
                const prompt = result.formated.map((m) => m.content).join("\n");
                expect(prompt).not.toContain("OLD SUMMARY SENTINEL");
                expect(prompt).not.toContain("OLD QUOTE SENTINEL");
                expect(records).toEqual(before);
            }
            const restored = await structuredAssembly({ records, messages, maxContext: 6000 }).run();
            expect(rawIds(restored.formated)).toEqual(["u2", "a2", "u3"]);
            expect(restored.report.memory?.items).toEqual(
                expect.arrayContaining([expect.objectContaining({ id: "gate", verified: true })]),
            );
            expect(records).toEqual(before);
        });

        it("reports required and related pages in their lanes and verifies the entries that held their tags", async () => {
            const dir = mkdtempSync(path.join(os.tmpdir(), "page-manifest-"));
            const cache = createVectorCache({ file: path.join(dir, "vectors.sqlite"), now: () => 1000 });
            onTestFinished(() => {
                cache.close();
                rmSync(dir, { recursive: true, force: true });
            });
            const embeddings = createEmbeddings({
                cache,
                transformers: {
                    runEmbedding: async (texts) => texts.map(() => new Float32Array([1, 0])),
                    runImageCaption: async () => "",
                    runTextGeneration: async () => "",
                    dispose: async () => {},
                },
            }).forJob({
                db: { hypaModel: "MiniLM" } as never,
                supaMemoryKey: "",
                signal: new AbortController().signal,
            });
            for (const removeTag of [false, true]) {
                const [scene, charter, ada, hidden] = memoryRecords(["scene", "charter", "ada", "hidden"]).pages;
                Object.assign(scene, { type: "scene", title: "At the gate", participants: ["ada"], sections: [] });
                Object.assign(charter, {
                    title: "Charter",
                    contextMode: "always",
                    sections: [{ ...charter.sections[0], heading: "overview" }],
                });
                Object.assign(ada, {
                    type: "character",
                    title: "Ada",
                    sections: [{ ...ada.sections[0], heading: "currentState", body: "Waiting patiently" }],
                });
                hidden.contextMode = "never";
                const records = { ...stored([]), pages: [scene, charter, ada, hidden], stage: ["ada"] };
                const assembly = structuredAssembly({
                    embeddings,
                    db: { hypaModel: "MiniLM" },
                    messages: fiveMessages,
                    maxContext: 10000,
                    records,
                    settings: {
                        flowEvents: 0,
                        requiredCap: 1200,
                        laneTargets: { pages: 600, events: 0, evidence: 0, threads: 0 },
                    },
                    useDynamicSlot: true,
                    template: [{ type: "memory" }, CHAT_CARD],
                    editRequest: (entries) =>
                        entries.map((entry) => ({
                            ...entry,
                            content: entry.content.replace(
                                "[m:ada#dynamic]",
                                removeTag ? "[removed]" : "[m:ada#dynamic]",
                            ),
                        })),
                });
                const result = await assembly.run();
                const stable = result.formated.find(({ memo }) => memo === "supaMemory")!.content;
                expect(stable).toBe(`${rule}\n\nCurrent facts:\nCharter | overview: Saved 한글 😀`);
                expect(result.texts.at(-2)).toContain("\nAt the gate | present: Ada");
                expect(result.texts.at(-2)).not.toContain("\nCharter");
                expect(result.texts.join("\n")).not.toContain("[m:");
                expect(stable).not.toContain("Waiting patiently");
                expect(result.texts.at(-2)).toContain("Ada | currentState: Waiting patiently");
                expect(result.texts.at(-1)).toBe(fiveMessages.at(-1)!.data);
                expect(result.report.memory).toMatchObject({
                    items: [
                        { id: "scene", kind: "page", lane: "required", verified: true },
                        { id: "charter", kind: "page", lane: "required", verified: true },
                        { id: "ada", kind: "page", lane: "pages", verified: !removeTag },
                    ],
                    excluded: expect.arrayContaining([{ id: "hidden", kind: "page", lane: "pages", reason: "never" }]),
                    lanes: expect.arrayContaining([
                        { lane: "required", target: 1200, spent: expect.any(Number) },
                        {
                            lane: "pages",
                            target: 600,
                            spent: "Ada | currentState: Waiting patiently".length,
                        },
                    ]),
                });
                expect(result.report.memory!.lanes!.find(({ lane }) => lane === "required")!.spent).toBeGreaterThan(0);
                expect(result.texts.join("\n")).not.toContain("[m:hidden]");
            }
        });

        it("returns a named alert for required overflow in sends and previews even with inlay errors enabled", async () => {
            for (const preview of [false, true]) {
                for (const requiredCap of [1, 10000]) {
                    const [scene, charter] = memoryRecords(["scene", "charter"]).pages;
                    Object.assign(scene, {
                        type: "scene",
                        title: "Gate scene",
                        participants: [],
                        sections: [{ ...scene.sections[0], body: "Whole scene ".repeat(100) }],
                    });
                    Object.assign(charter, {
                        title: "Binding charter",
                        contextMode: "always",
                        sections: [{ ...charter.sections[0], heading: "overview" }],
                    });
                    const assembly = structuredAssembly({
                        messages: fiveMessages,
                        maxContext: 1000,
                        preview,
                        db: { inlayErrorResponse: true },
                        records: { ...stored([]), pages: [scene, charter] },
                        settings: { requiredCap, flowEvents: 0 },
                    });
                    const before = structuredClone(assembly.chat);
                    const result = await assemblePrompt(assembly.host, {
                        chatAdditonalTokens: 3,
                        continue: false,
                        generationId: "required-overflow",
                        stageTimings: { stage1Duration: 0, stage2Duration: 0 },
                    });
                    expect(result).toMatchObject({
                        type: "alert",
                        error: expect.stringContaining("required memory pages"),
                    });
                    if (result.type !== "alert") throw new Error(JSON.stringify(result));
                    expect(result.error).toContain("Gate scene (");
                    expect(result.error).toContain("Binding charter (");
                    expect(result.error).toContain(`over the limit of ${requiredCap === 1 ? 1 : 500}`);
                    expect(assembly.chat).toEqual(before);
                    expect(assembly.recordGap).not.toHaveBeenCalled();
                }
            }
        });

        it("sends and previews without the old sections of always pages where the rest fits, and reports the pages", async () => {
            for (const preview of [false, true]) {
                const [ada, mill] = memoryRecords(["ada", "mill"]).pages;
                const section = (heading: string, body: string) => ({ ...ada.sections[0], heading, body });
                Object.assign(ada, {
                    type: "character",
                    title: "Ada",
                    contextMode: "always",
                    sections: [section("currentState", "Waiting"), section("goals", "- Find the key\n".repeat(20))],
                });
                Object.assign(mill, {
                    type: "location",
                    title: "Mill",
                    contextMode: "always",
                    sections: [section("Secrets", "A hatch behind the wheel. ".repeat(10))],
                });
                const result = await structuredAssembly({
                    messages: fiveMessages,
                    maxContext: 10000,
                    preview,
                    records: { ...stored([]), pages: [ada, mill] },
                    settings: { requiredCap: 200, flowEvents: 0 },
                }).run();
                expect(result.texts.join("\n")).toContain("Ada | currentState: Waiting");
                expect(result.texts.join("\n")).not.toMatch(/Find the key|hatch/);
                expect(result.report.memory).toMatchObject({
                    items: [
                        {
                            id: "ada",
                            lane: "required",
                            verified: true,
                            slots: { included: ["currentState"], omitted: { goals: "budget" } },
                        },
                    ],
                    excluded: ["ada", "mill"].map((id) => ({ id, kind: "page", lane: "required", reason: "budget" })),
                });
            }
        });

        it("drops only active unsuppressed coverage, retaining the assistant window and an older continue target", async () => {
            const messages: Entry[] = Array.from({ length: 6 }, (_, i) => [
                { chatId: `u${i + 1}`, data: `User ${i + 1}`, role: "user" as const },
                { chatId: `a${i + 1}`, data: `Reply ${i + 1}`, role: "char" as const },
            ]).flat();
            messages.push({ chatId: "u7", data: "Now" });
            const records = anchored(
                stored([
                    event("active", ["u1", "a1"]),
                    event("stale", ["u2", "a2"], { status: "stale" }),
                    event("retracted", ["u3", "a3"], { status: "retracted" }),
                    event("suppressed", ["u4", "a4"], { suppressed: true }),
                    event("recent", ["u5", "a5", "u6", "a6"]),
                ]),
                messages,
            );
            for (const { continued, preview } of [
                { continued: false, preview: false },
                { continued: true, preview: false },
                { continued: false, preview: true },
            ]) {
                const assembly = structuredAssembly({
                    messages,
                    records,
                    preview,
                    maxContext: 6000,
                    settings: { windowTurns: 2 },
                });
                const result = await assembly.run(continued ? { continue: true, continueMessageId: "a1" } : {});
                expect(rawIds(result.formated)).toEqual([
                    ...(continued ? ["a1"] : []),
                    "u2",
                    "a2",
                    "u3",
                    "a3",
                    "u4",
                    "a4",
                    "u5",
                    "a5",
                    "u6",
                    "a6",
                    "u7",
                ]);
                expect(result.formated[0]).toMatchObject({ role: "system", memo: "supaMemory" });
                expect(result.texts.find((text) => text.includes("Recent events"))).toContain(
                    "Turn 1: (Morning) active: active",
                );
                expect(result.formated[0].content).not.toContain("[m:");
                expect(result.report.memory).toMatchObject({ kind: "structuredMemory", coverage: "covered" });
                expect(assembly.confirmGap).not.toHaveBeenCalled();
            }
        });

        it("reports an empty card as a gap only when its dropped covered history has text or media, without asking", async () => {
            for (const [data, coverage] of [
                ["A remembered promise", "gap"],
                ["{{inlayeddata::pic}}", "gap"],
                ["   ", "covered"],
            ] as const) {
                const messages: Entry[] = [
                    { chatId: "old", role: "user", data },
                    { chatId: "a0", role: "char", data: "Old reply" },
                    { chatId: "u1", role: "user", data: "Recent user" },
                    { chatId: "a1", role: "char", data: "Recent reply" },
                    { chatId: "now", role: "user", data: "Now" },
                ];
                const assembly = structuredAssembly({
                    greeting: "",
                    messages,
                    records: anchored(stored([event("past", ["old"])]), messages),
                    settings: {
                        flowEvents: 0,
                        laneTargets: { flow: 0, pages: 0, events: 0, evidence: 0, threads: 0 },
                    },
                    maxContext: 6000,
                    gapConfirmTokens: 0,
                    readInlay: async () => ({ type: "image", data: "data:image/png;base64,AA==", width: 1, height: 1 }),
                });
                const { report, formated } = await assembly.run();
                expect(rawIds(formated)).not.toContain("old");
                expect(rawIds(formated)).toEqual(["a0", "u1", "a1", "now"]);
                expect(report.memory, data).toMatchObject({ kind: "structuredMemory", coverage, tokens: 0, items: [] });
                expect(report.memory!.stages).toContainEqual({ stage: "card", reason: "empty" });
                expect(report.memory!.stages!.some(({ stage }) => stage === "gap")).toBe(false);
                expect(assembly.confirmGap).not.toHaveBeenCalled();
                expect(assembly.recordGap).not.toHaveBeenCalled();
            }
        });

        it("reports only the memory budget reduction for Structured Memory", async () => {
            const assembly = structuredAssembly({ messages: fiveMessages, maxContext: 1000 });
            Object.assign(assembly.host.db.hypaV3Presets[0].settings, {
                budgetMode: "tokens",
                memoryBudgetTokens: 900,
                lookaheadHeadroomTokens: 800,
                extraSummarizationTokens: 700,
            });
            const { report } = await assembly.run();
            // The prompt budget is 1000 - 10; memory is capped at half of it.
            expect(report.memory!.budget).toBe(495);
            expect(report.memory!.budgetReduced).toEqual([{ field: "memory", configured: 900, applied: 495 }]);
        });

        it("reports a late recheck gap once per lost history source, excluding surviving copies, examples and the marker", async () => {
            const options = {
                messages: fiveMessages,
                maxContext: 600,
                examples: "{{user}}: ex u\n{{char}}: ex c",
                promptSettings: { trimStartNewChat: false },
                template: [CHAT_CARD, CHAT_CARD],
            };
            const baseline = await structuredAssembly(options).run();
            expect(baseline.report.memory).toMatchObject({ coverage: "covered", gapTokens: 0 });
            expect(baseline.report.memory!.stages).toEqual([
                { stage: "window", reason: "chosen" },
                { stage: "lanes", reason: "empty" },
                { stage: "card", reason: "empty" },
                { stage: "writer", reason: "due" },
            ]);

            const padding = "x".repeat(410);
            const assembly = structuredAssembly({
                ...options,
                editRequest: (entries) => [
                    ...entries,
                    { ...entries.find(({ memo }) => memo === "m2")!, removable: false },
                    { role: "system", content: padding },
                ],
            });
            const { report, texts } = await assembly.run();
            // Selection counts 50 + response 10 + examples 2*7 + greeting 6 + history 5*23 = 195 < 600.
            // Two ranges cost 2*(14 + marker 21 + 6 + 5*23) = 312; the hook adds m2 (23) and
            // padding (410+3): 748 > 600-10. Clearing both occurrences of examples, marker,
            // greeting, m1 and m2 frees 2*(14+21+6+23+23) = 174, leaving 574.
            // Only greeting (3+3) and m1 (20+3) are lost sources: gap = 6+23 = 29, not doubled.
            // The separate m2 copy still carries m2; examples and the marker never count as gap.
            expect(texts).toEqual([
                ...fiveMessages.slice(2).map(({ data }) => data),
                ...fiveMessages.slice(2).map(({ data }) => data),
                fiveMessages[1].data,
                padding,
            ]);
            expect(report.memory).toMatchObject({ coverage: "gap", gapTokens: 29 });
            expect(report.memory!.stages).toEqual([
                { stage: "window", reason: "chosen" },
                { stage: "lanes", reason: "empty" },
                { stage: "gap", reason: "unasked" },
                { stage: "card", reason: "empty" },
                { stage: "writer", reason: "due" },
            ]);
            expect(assembly.confirmGap).not.toHaveBeenCalled();
            expect(assembly.recordGap).not.toHaveBeenCalled();
        });

        it("adds a late recheck gap to the selection gap without asking again or replacing its stage reason", async () => {
            const options = { messages: fiveMessages, maxContext: 160 };
            const baseline = await structuredAssembly(options).run();
            expect(baseline.texts).toEqual(fiveMessages.slice(1).map(({ data }) => data));
            expect(baseline.report.memory).toMatchObject({ coverage: "gap", gapTokens: 29 });

            const padding = "x".repeat(60);
            const assembly = structuredAssembly({
                ...options,
                editRequest: (entries) => [...entries, { role: "system", content: padding }],
            });
            const { report, texts } = await assembly.run();
            // Selection: 50 + response 10 + greeting 6 + 5*23 = 181 > 160.
            // It drops greeting (6) and m1 (23), leaving 152: selection gap = 29.
            // The hook adds 60+3 to the four remaining messages: 4*23+63 = 155 > 160-10.
            // Recheck drops m2 (23), leaving 132; total gap = 29+23 = 52.
            expect(texts).toEqual([...fiveMessages.slice(2).map(({ data }) => data), padding]);
            expect(report.memory).toMatchObject({ coverage: "gap", gapTokens: 52 });
            expect(report.memory!.stages).toEqual([
                { stage: "window", reason: "chosen" },
                { stage: "lanes", reason: "empty" },
                { stage: "gap", reason: "continued" },
                { stage: "card", reason: "empty" },
                { stage: "writer", reason: "due" },
            ]);
            expect(assembly.confirmGap).toHaveBeenCalledTimes(1);
            expect(assembly.confirmGap).toHaveBeenCalledWith(expect.objectContaining({ gapTokens: 29 }));
            expect(assembly.recordGap).not.toHaveBeenCalled();
        });

        it("trims uncovered history oldest first, without charging examples or the marker to the gap or emitting an empty card", async () => {
            for (const maxContext of [175, 130]) {
                const assembly = structuredAssembly({
                    messages: fiveMessages,
                    maxContext,
                    examples: "<START>\nUser: Example user\nCounter: Example reply",
                    promptSettings: { trimStartNewChat: false },
                });
                const result = await assembly.run();
                // Allowance 50 + response 10 + greeting 6 + five messages at 23 = 181.
                // The marker comes from the allowance. Dropping it frees 21; at 130 the greeting
                // and oldest pair must also go: 6 + 23 + 23 = 52 gap tokens.
                expect(result.texts).toEqual(
                    maxContext === 175
                        ? ["Hi!", ...fiveMessages.map((m) => m.data)]
                        : fiveMessages.slice(2).map((m) => m.data),
                );
                expect(result.formated.some((m) => m.memo === "supaMemory")).toBe(false);
                expect(result.report.memory).toMatchObject({
                    kind: "structuredMemory",
                    tokens: 0,
                    items: [],
                    coverage: maxContext === 175 ? "covered" : "gap",
                });
                expect(assembly.confirmGap.mock.calls).toEqual(
                    maxContext === 175 ? [] : [[{ gapTokens: 52, plannedCalls: 2 }]],
                );
                expect(assembly.recordGap).not.toHaveBeenCalled();
            }
        });

        it("marks paused and not-automatic notices with the selected prompt mode", async () => {
            for (const fineTuning of [false, true]) {
                for (const held of [false, true]) {
                    const assembly = structuredAssembly({
                        messages: fiveMessages,
                        maxContext: 2000,
                        records: { ...stored([]), paused: !held, ...(held ? { adoptionHeld: true } : {}) },
                        settings: { fineTuning, cadence: "everyTurn" },
                    });
                    const result = await assemblePrompt(assembly.host, {
                        chatAdditonalTokens: 3,
                        continue: false,
                        generationId: "notice",
                        stageTimings: { stage1Duration: 0, stage2Duration: 0 },
                    });
                    expect(result).toMatchObject({
                        generationInfo: {
                            memory: {
                                state: held ? "notAutomatic" : "skipped",
                                reason: held ? "awaitingAdoption" : "writerPaused",
                            },
                        },
                    });
                    if (result.type !== "prompt") throw new Error(JSON.stringify(result));
                    expect(Boolean(result.generationInfo?.memory?.customPrompt)).toBe(fineTuning);
                }
            }
        });

        it("leaves a held send without a gap question or task and explains the hold in its reply receipt", async () => {
            const assembly = structuredAssembly({
                messages: fiveMessages,
                maxContext: 150,
                gapConfirmTokens: 0,
                records: { ...stored([]), adoptionHeld: true },
                settings: { cadence: "everyTurn" },
            });
            const result = await assemblePrompt(assembly.host, {
                chatAdditonalTokens: 3,
                continue: false,
                generationId: "held",
                stageTimings: { stage1Duration: 0, stage2Duration: 0 },
            });
            expect(result.type).toBe("prompt");
            expect(result).not.toHaveProperty("memoryTask");
            expect(result).toMatchObject({
                generationInfo: { memory: { state: "notAutomatic", reason: "awaitingAdoption" } },
            });
            expect(assembly.confirmGap).not.toHaveBeenCalled();
            expect(assembly.recordGap).not.toHaveBeenCalled();
        });

        it("offers a gap only above the threshold with recordable work, and previews select without asking or writing", async () => {
            for (const row of [
                { threshold: 51, preview: false, status: undefined, asks: true },
                { threshold: 52, preview: false, status: undefined, asks: false },
                { threshold: 51, preview: true, status: undefined, asks: false },
                { threshold: 51, preview: false, status: "stale" as const, asks: false },
                { threshold: 51, preview: false, status: "retracted" as const, asks: false },
                { threshold: 51, preview: false, status: "suppressed" as const, asks: false },
            ]) {
                const records = stored(
                    row.status
                        ? [
                              event(
                                  "recorded",
                                  ["m1", "m2", "m3", "m4"],
                                  row.status === "suppressed" ? { suppressed: true } : { status: row.status },
                              ),
                          ]
                        : [],
                );
                const before = structuredClone(records);
                const assembly = structuredAssembly({
                    messages: fiveMessages,
                    maxContext: 150,
                    records,
                    preview: row.preview,
                    gapConfirmTokens: row.threshold,
                });
                const result = await assembly.run();
                expect(result.texts, JSON.stringify(row)).toEqual(fiveMessages.slice(2).map((m) => m.data));
                expect(result.report.memory).toMatchObject({ coverage: "gap", confirmedThrough: "m4" });
                expect(assembly.confirmGap).toHaveBeenCalledTimes(row.asks ? 1 : 0);
                expect(assembly.recordGap).not.toHaveBeenCalled();
                expect(records).toEqual(before);
            }
        });

        it("fails instead of dropping the raw window or continue target at selection and after editRequest", async () => {
            for (const row of [
                { continued: false, late: false, maxContext: 128, padding: 0 },
                { continued: true, late: false, maxContext: 140, padding: 0 },
                { continued: false, late: true, maxContext: 400, padding: 330 },
                { continued: true, late: true, maxContext: 400, padding: 310 },
            ]) {
                const assembly = structuredAssembly({
                    messages: fiveMessages,
                    maxContext: row.maxContext,
                    editRequest: row.late
                        ? (entries) => [
                              ...entries.map((entry) => ({ ...entry, removable: true })),
                              { role: "system", content: "x".repeat(row.padding), removable: true },
                          ]
                        : undefined,
                });
                const result = await assemblePrompt(assembly.host, {
                    chatAdditonalTokens: 3,
                    continue: row.continued,
                    ...(row.continued ? { continueMessageId: "m2" } : {}),
                    generationId: "protected-window",
                    stageTimings: { stage1Duration: 0, stage2Duration: 0 },
                });
                expect(result, JSON.stringify(row)).toMatchObject({
                    type: "error",
                    error: expect.stringContaining("The minimum required token is greater than the max context size"),
                });
                if (result.type === "error") expect(result.error.includes("At token rechecking")).toBe(row.late);
                expect(assembly.recordGap).not.toHaveBeenCalled();
            }
        });

        it("places volatile memory immediately before the latest user despite a chat range, keeping stable memory in its card", async () => {
            for (const apart of [false, true]) {
                const assembly = structuredAssembly({
                    messages: fiveMessages,
                    maxContext: 4000,
                    records: anchored(
                        stored(
                            [event("past", ["m1", "m2"])],
                            [{ id: "open", title: "Find the key", who: [], state: "open" }],
                        ),
                        fiveMessages,
                    ),
                    useDynamicSlot: apart,
                    template: [{ type: "memory" }, { type: "chat", rangeStart: -1, rangeEnd: "end" }],
                });
                const result = await assembly.run();
                expect(result.texts.at(-1)).toBe(fiveMessages[4].data);
                expect(result.formated[0].memo).toBe("supaMemory");
                expect(result.texts[0]).toContain(rule);
                expect(result.texts[0]).toContain("\nTurn 1: (Morning) past: past");
                expect(result.formated).toHaveLength(2);
                expect(result.texts[0]).toContain("\nFind the key (open)");
                expect(result.texts.join("\n")).not.toContain("[m:");
                expect(result.report.memory!.items).toEqual(
                    expect.arrayContaining([
                        expect.objectContaining({ id: "past", lane: "flow", verified: true }),
                        expect.objectContaining({ id: "open", lane: "threads", verified: true }),
                    ]),
                );
            }
        });

        it("sends the card without its item tags, counts what it sends, and names the card's entries by index", async () => {
            for (const apart of [false, true]) {
                const assembly = structuredAssembly({
                    messages: fiveMessages,
                    maxContext: 4000,
                    records: anchored(
                        stored(
                            [event("past", ["m1", "m2"])],
                            [{ id: "open", title: "Find the key", who: [], state: "open" }],
                        ),
                        fiveMessages,
                    ),
                    useDynamicSlot: apart,
                    template: [{ type: "memory" }, { type: "chat", rangeStart: -1, rangeEnd: "end" }],
                });
                const result = await assembly.run();
                expect(result.texts.join("\n")).not.toContain("[m:");
                expect(result.texts.join("\n")).not.toContain("bracketed tags");
                expect(result.generationInfo.inputTokens).toBe(
                    await countPromptTokens(assembly.host.tokenizer, result.formated),
                );
                expect(result.memoryBlock).toEqual([0]);
                expect(result.report.memory!.items!.map(({ verified }) => verified)).toEqual([true, true]);
            }
            const legacy = await contextAssembly({ messages: fiveMessages, maxContext: 4000 }).run();
            expect(legacy.memoryBlock).toBeUndefined();
        });

        it("verifies each manifest tag after editRequest and demotes coverage when only one item is lost", async () => {
            for (const loseTag of [false, true]) {
                const assembly = structuredAssembly({
                    messages: fiveMessages,
                    maxContext: 4000,
                    records: anchored(
                        stored(
                            [event("past", ["m1", "m2"])],
                            [{ id: "open", title: "Find the key", who: [], state: "open" }],
                        ),
                        fiveMessages,
                    ),
                    editRequest: (entries) =>
                        entries.map((entry) => ({
                            ...entry,
                            content: entry.content.replace("[m:open]", loseTag ? "[removed]" : "[m:open]"),
                        })),
                });
                const { report } = await assembly.run();
                expect(report.memory).toMatchObject({
                    kind: "structuredMemory",
                    coverage: loseTag ? "unknown" : "covered",
                    confirmedThrough: "m4",
                    writer: { state: "pending" },
                    items: [
                        { id: "past", kind: "event", lane: "flow", verified: true },
                        { id: "open", kind: "thread", lane: "threads", verified: !loseTag },
                    ],
                    lanes: [
                        { lane: "required", target: 1500, spent: 0 },
                        {
                            lane: "flow",
                            target: 1500,
                            spent: "Turn 1: (Morning) past: past".length,
                        },
                        { lane: "pages", target: 0, spent: 0 },
                        { lane: "events", target: 0, spent: 0 },
                        { lane: "evidence", target: 0, spent: 0 },
                        { lane: "threads", target: 300, spent: "Find the key (open)".length },
                    ],
                    stages: [
                        { stage: "window", reason: "chosen" },
                        { stage: "lanes", reason: "filled" },
                        { stage: "card", reason: loseTag ? "partial" : "verified" },
                        { stage: "writer", reason: "due" },
                    ],
                });
            }
        });

        it("caps excluded records with the worst reasons first and preserves the total", async () => {
            const irrelevant = Array.from({ length: CONTEXT_MEMORY_EXCLUDED + 3 }, (_, i) =>
                event(`irrelevant-${i}`, []),
            );
            const assembly = structuredAssembly({
                messages: fiveMessages,
                maxContext: 4000,
                records: stored(
                    [...irrelevant, event("never", [], { suppressed: true }), event("stale", [], { status: "stale" })],
                    [{ id: "expensive", title: "x".repeat(3000), who: [], state: "open" }],
                ),
            });
            const { report } = await assembly.run();
            expect(report.memory!.excludedTotal).toBe(CONTEXT_MEMORY_EXCLUDED + 6);
            expect(report.memory!.excluded).toEqual([
                { id: "stale", kind: "event", lane: "events", reason: "stale" },
                { id: "never", kind: "event", lane: "events", reason: "never" },
                { id: "expensive", kind: "thread", lane: "threads", reason: "budget" },
                ...irrelevant
                    .slice(0, CONTEXT_MEMORY_EXCLUDED - 3)
                    .map(({ id }) => ({ id, kind: "event", lane: "events", reason: "not-relevant" })),
            ]);
        });

        it("selects Structured Memory without a task service and ignores stored legacy summary fields", async () => {
            const messages = [
                { chatId: "u1", data: "User one", role: "user" as const },
                { chatId: "a1", data: "Reply one", role: "char" as const },
                { chatId: "u2", data: "User two", role: "user" as const },
                { chatId: "a2", data: "Reply two", role: "char" as const },
            ];
            const { run, chat } = contextAssembly({
                messages,
                hypaV3: true,
                memoryMode: "structuredMemory",
                maxContext: 2000,
                db: { preferDynamicSlot: false },
            });
            chat.hypaV3Data = {
                summaries: [{ text: "Stored memory card", chatMemos: ["u1", "a1"], isImportant: false }],
            };
            chat.supaMemoryData = "Stored Supa card";
            const { texts, report } = await run();
            expect(report.memory).toMatchObject({ kind: "structuredMemory", confirmedThrough: "a1" });
            for (const message of messages) expect(texts).toContain(message.data);
            expect(texts.join("\n")).not.toContain("Stored memory card");
            expect(texts.join("\n")).not.toContain("Stored Supa card");
            expect(texts.join("\n")).not.toContain("<Past Events Summary>");
            // With memory off on this character, configured memoryMode still offers the trim decision.
            const { run: trimmedRun, host } = contextAssembly({
                messages: messages.map((message) => ({ ...message, data: message.data.repeat(8) })),
                memoryMode: "structuredMemory",
                maxContext: 180,
                db: { preferDynamicSlot: false },
            });
            const confirm = vi.fn(async () => "trim" as const);
            host.memoryTrim.confirm = confirm;
            await trimmedRun();
            expect(confirm).toHaveBeenCalledTimes(1);
        });

        it("retains committed off-stage character longTerm in stable and stages newly matched ability deltas with valid context reports", async () => {
            const cache = createVectorCache({ file: ":memory:", now: () => 0 });
            onTestFinished(() => cache.close());
            const orthogonalEmbeddings = createEmbeddings({
                cache,
                transformers: {
                    runEmbedding: async (texts) =>
                        texts.map((text) => new Float32Array(text.includes(": ") ? [0, 1] : [1, 0])),
                    runImageCaption: async () => "",
                    runTextGeneration: async () => "",
                    dispose: async () => {},
                },
            }).forJob({
                db: { hypaModel: "MiniLM" } as never,
                supaMemoryKey: "",
                signal: new AbortController().signal,
            });
            const [adaBase, benBase] = memoryRecords(["ada", "ben"], "placeholder").pages;
            const ada = {
                ...adaBase,
                type: "character" as const,
                title: "Ada",
                contextMode: "auto" as const,
                sections: [
                    { ...adaBase.sections[0], heading: "identity", body: "Harbor locksmith" },
                    { ...adaBase.sections[0], heading: "currentState", body: "Inspecting the sluice gate" },
                ],
                relationships: [],
                entries: [
                    {
                        id: "ab-lock",
                        slot: "abilities" as const,
                        label: "Lockpicking",
                        text: "Opens warded harbor locks cleanly",
                        locked: false,
                        updatedAt: 1,
                        provenance: [],
                        sources: [],
                    },
                ],
            };
            const ben = {
                ...benBase,
                type: "character" as const,
                title: "Ben",
                contextMode: "auto" as const,
                sections: [
                    { ...benBase.sections[0], heading: "identity", body: "Pier watchman" },
                    { ...benBase.sections[0], heading: "currentState", body: "Holding the lantern" },
                ],
                relationships: [],
                entries: [],
            };

            const template = [{ type: "memory" as const }, CHAT_CARD];
            const pageSettings = {
                windowTurns: 4,
                flowEvents: 0,
                laneTargets: { flow: 0, pages: 1200, events: 0, evidence: 0, threads: 0 },
            };

            // Turn 1: Ada and Ben are on stage; both commit identity even with orthogonal embeddings (no ability mentioned yet).
            const t1 = await structuredAssembly({
                greeting: "",
                messages: [{ chatId: "u1", role: "user", data: "Check the harbor gate." }],
                maxContext: 10000,
                embeddings: orthogonalEmbeddings,
                db: { hypaModel: "MiniLM" },
                template,
                useDynamicSlot: true,
                settings: pageSettings,
                records: { ...stored([]), pages: [ada, ben], stage: ["ada", "ben"] },
                placement: { now: 1_000_000, policy: { prefixFlushItems: 4, estimatedCacheTtlMs: 60_000 } },
            }).run();
            expect(parseContextReport(t1.report)).not.toBeNull();
            expect(t1.report.memory?.placement).toEqual({ action: "initial", midTermIncluded: false });
            expect(t1.texts[0]).toContain("Ada | identity: Harbor locksmith");
            expect(t1.texts[0]).toContain("Ben | identity: Pier watchman");
            expect(t1.texts.join("\n")).not.toContain("[m:");
            expect(t1.memoryPlacement?.prefixItems.find(({ id }) => id === "ada")?.characterLongTerm).toEqual({
                identity: true,
                abilityIds: [],
            });

            // Turn 2: Ben leaves stage (off-stage & unmentioned) AND user mentions Lockpicking ->
            // stable stays byte-identical, Ben's identity stays verified & not excluded, Ada's ability stages in volatile!
            const t2 = await structuredAssembly({
                greeting: "",
                messages: [
                    { chatId: "u1", role: "user", data: "Check the harbor gate." },
                    { chatId: "a1", role: "char", data: "The gate is locked tight." },
                    { chatId: "u2", role: "user", data: "Use Lockpicking to open it." },
                ],
                maxContext: 10000,
                embeddings: orthogonalEmbeddings,
                db: { hypaModel: "MiniLM" },
                template,
                useDynamicSlot: true,
                settings: pageSettings,
                records: { ...stored([]), pages: [ada, ben], stage: ["ada"] },
                placement: {
                    previous: t1.memoryPlacement,
                    now: 1_010_000,
                    policy: { prefixFlushItems: 4, estimatedCacheTtlMs: 60_000 },
                },
            }).run();
            expect(parseContextReport(t2.report)).not.toBeNull();
            expect(t2.report.memory?.placement).toEqual({ action: "reused", staged: true, midTermIncluded: false });
            expect(t2.texts[0]).toBe(t1.texts[0]);
            expect(t2.texts.join("\n")).not.toContain("[m:");
            expect(t2.texts.at(-2)).toContain("Ada | abilities: - Lockpicking: Opens warded harbor locks cleanly");
            expect(t2.texts.at(-2)).not.toContain("Pier watchman");
            expect(t2.texts.at(-2)).not.toContain("Holding the lantern");

            const ada2 = t2.report.memory?.items?.find(({ id }) => id === "ada")!;
            expect(ada2).toMatchObject({ lane: "pages", verified: true });
            expect(ada2.slots?.included).toEqual(["identity", "currentState", "abilities"]);
            expect(ada2.slots?.omitted?.identity).toBeUndefined();
            expect(ada2.slots?.omitted?.abilities).toBeUndefined();
            expect(ada2.slots?.omitted?.currentState).toBeUndefined();

            const ben2 = t2.report.memory?.items?.find(({ id }) => id === "ben")!;
            expect(ben2).toMatchObject({ lane: "pages", verified: true, slots: { included: ["identity"] } });
            expect(t2.report.memory?.excluded?.some(({ id }) => id === "ben")).toBe(false);
            expect(t2.memoryPlacement?.prefixItems.find(({ id }) => id === "ben")?.characterLongTerm).toEqual({
                identity: true,
                abilityIds: [],
            });

            // Turn 3: Flush promotes Ada's identity + Lockpicking into a single stable line and evicts off-stage Ben.
            const t3 = await structuredAssembly({
                greeting: "",
                messages: [
                    { chatId: "u1", role: "user", data: "Check the harbor gate." },
                    { chatId: "a1", role: "char", data: "The gate is locked tight." },
                    { chatId: "u2", role: "user", data: "Use Lockpicking to open it." },
                ],
                maxContext: 10000,
                embeddings: orthogonalEmbeddings,
                db: { hypaModel: "MiniLM" },
                template,
                useDynamicSlot: true,
                settings: pageSettings,
                records: { ...stored([]), pages: [ada, ben], stage: ["ada"] },
                placement: {
                    previous: t2.memoryPlacement,
                    now: 1_020_000,
                    policy: { prefixFlushItems: 1, estimatedCacheTtlMs: 60_000 },
                },
            }).run();
            expect(parseContextReport(t3.report)).not.toBeNull();
            expect(t3.report.memory?.placement).toEqual({
                action: "rebuilt",
                reason: "longTerm_flush",
                midTermIncluded: false,
            });
            expect(t3.texts[0]).toContain(
                "Ada | identity: Harbor locksmith | abilities: - Lockpicking: Opens warded harbor locks cleanly",
            );
            expect(t3.texts[0]).not.toContain("Pier watchman");
            expect(t3.texts.at(-2)).not.toContain("Lockpicking");
            expect(t3.report.memory?.items?.some(({ id }) => id === "ben")).toBe(false);
            expect(t3.report.memory?.excluded).toContainEqual({
                id: "ben",
                kind: "page",
                lane: "pages",
                reason: "not-relevant",
            });
        });
    });
});
