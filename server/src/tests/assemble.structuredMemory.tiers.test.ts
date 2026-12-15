// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseContextReport } from "../../../shared/contextReport.ts";
import type { Message } from "../../../shared/database.ts";
import { createHypaV3Preset } from "../../../shared/hypaV3Presets.ts";
import { resolveModelInfo } from "../../../shared/llm/models.ts";
import type { OpenAIChat } from "../../../shared/openai.ts";
import type { MemoryEvent, MemoryFact, MemoryPage } from "../../../shared/structuredMemory.ts";
import { messageSourceHash } from "../data/memoryStore.ts";
import { getClaudeCacheControls, limitCacheControls } from "../llm/claudeObserver.ts";
import type { AssemblyMemoryJob } from "../prompt/assemble.ts";
import type { MemoryRecords } from "../prompt/memory/structured/step.ts";
import {
    CHAT_CARD,
    contextAssembly,
    type Entry,
    fiveMessages,
    type Options,
    selectOnlyJob,
} from "./assembleHarness.ts";
import { toClaudeWireBody } from "./fixtures/memory/structured/cacheDiagnostics.ts";
import { SECRETS } from "./llmProviderAdaptersHarness.ts";
import {
    body as requestBody,
    harness as requestHarness,
    json,
    makeRecords,
    run as runRequest,
} from "./llmRequestsHarness.ts";
import { memoryRecords } from "./memoryFixtures.ts";

afterEach(() => {
    vi.restoreAllMocks();
});

const RULE_HEADER =
    "These records are authoritative for the past, and the scene for the present; recent messages win over both.";

function storedRecords(overrides: Partial<MemoryRecords> = {}): MemoryRecords {
    return {
        events: [],
        facts: [],
        threads: [],
        pages: [],
        stage: [],
        runs: [],
        paused: false,
        ...overrides,
    };
}

function makeScene(title = "At the gate", body = "Lanterns lit"): MemoryPage {
    const [scene] = memoryRecords(["scene"], body).pages;
    return {
        ...scene,
        type: "scene",
        title,
        contextMode: "always",
        participants: [],
        sections: [{ ...scene.sections[0], heading: "location", body }],
    };
}

function makeAlwaysPage(id = "charter", title = "Charter", body = "Never break the oath"): MemoryPage {
    const [page] = memoryRecords([id], body).pages;
    return {
        ...page,
        title,
        contextMode: "always",
        sections: [{ ...page.sections[0], heading: "overview", body }],
    };
}

function anchoredEvent(
    id: string,
    messages: readonly Entry[],
    sourceIds: readonly string[],
    fields: Partial<MemoryEvent> = {},
): MemoryEvent {
    const storedMessages: Message[] = messages.map(({ chatId, data, role, disabled }) => ({
        chatId,
        data,
        role: role ?? "user",
        ...(disabled === undefined ? {} : { disabled }),
    }));
    const byId = new Map(storedMessages.map((message, index) => [message.chatId!, { message, index }]));
    return {
        ...memoryRecords([id], id).events[0],
        createdRevision: 1,
        sources: sourceIds.map((messageId) => {
            const entry = byId.get(messageId)!;
            return { messageId, index: entry.index, hash: messageSourceHash(entry.message) };
        }),
        ...fields,
    };
}

function structuredAssembly(
    options: Options & {
        records?: MemoryRecords;
        settings?: Record<string, unknown>;
    },
) {
    const records = options.records ?? storedRecords();
    const preset = createHypaV3Preset(
        "Structured",
        {
            budgetMode: "ratio",
            memoryTokensRatio: 0.5,
            gapConfirmTokens: 0,
            structured: {
                windowTurns: 10,
                laneSplit: "manual",
                flowEvents: 5,
                flowKeyLineEvents: 1,
                laneTargets: { flow: 600, pages: 0, events: 0, evidence: 0, threads: 300 },
                volatileBeforeLastUser: true,
                ...options.settings,
            },
        },
        "structured-tiers-test",
    );
    const vectorInput: AssemblyMemoryJob["vectorInput"] = (sourceGeneration) => ({
        sourceGeneration,
        chatRef: { chaId: "counter", chatId: "k" },
        epoch: "epoch",
        admittedRevision: "revision",
        speakerId: "counter",
        binding: { presetId: null, modelPresetId: null, personaId: null },
        effective: { presetId: "preset", modelPresetId: "model", fromChain: false },
        maxContext: options.maxContext ?? 10000,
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
        preview: false,
        input: true,
        sourceGeneration: () => 1,
        vectorInput,
        structuredMemory: {
            records: () => records,
            recordGap: vi.fn(async () => 0),
            taskInput: (sourceGeneration, confirmedBefore) => ({
                ...vectorInput(sourceGeneration),
                kind: "structuredMemory",
                confirmedBefore,
            }),
        },
    };
    return contextAssembly({
        ...options,
        maxContext: options.maxContext ?? 10000,
        hypaV3: true,
        memoryJob: job,
        db: {
            memoryAlgorithmType: "structuredMemory",
            hypaV3Presets: [preset],
            hypaV3PresetId: 0,
            ...options.db,
        },
    });
}

const markedIndexes = (formated: readonly OpenAIChat[]) =>
    formated.flatMap((entry, index) => (entry.cachePoint ? [index] : []));

describe("structured memory layered cache point alignment", () => {
    it("marks static, prefixMemory, and two trailing history entries before volatile and preserves all four Claude cache breakpoints", async () => {
        const records = storedRecords({
            pages: [makeScene(), makeAlwaysPage()],
            threads: [{ id: "t1", title: "Find the key", who: [], state: "open" }],
        });
        const assembly = structuredAssembly({
            greeting: "",
            messages: fiveMessages,
            records,
            db: { automaticCachePoint: true, aiModel: "claude-sonnet-4-5-20250929" },
            template: [
                { type: "plain", type2: "main", role: "system", text: "Stable instructions" },
                { type: "memory" },
                CHAT_CARD,
            ],
        });

        const result = await assembly.run();
        // [0] static, [1] prefixMemory, [2..5] m1..m4, [6] volatile, [7] m5 (latest user)
        expect(result.texts[0]).toBe("Stable instructions");
        expect(result.texts[1]).toBe(`${RULE_HEADER}\n\nCurrent facts:\nCharter | overview: Never break the oath`);
        expect(result.texts.at(-2)).toContain("At the gate | location: Lanterns lit");
        expect(result.texts.at(-2)).toContain("Find the key (open)");
        expect(result.texts.at(-1)).toBe(fiveMessages.at(-1)!.data);
        expect(markedIndexes(result.formated)).toEqual([0, 1, 4, 5]);
        expect(result.formated[6].cachePoint).toBeUndefined();
        expect(result.formated[7].cachePoint).toBeUndefined();

        // Check diagnostic wire body + limitCacheControls keeps all 4 breakpoints intact.
        const wireBody = toClaudeWireBody(result.formated, "claude-sonnet-4-5-20250929");
        limitCacheControls(wireBody);
        expect(getClaudeCacheControls(wireBody)).toHaveLength(4);
        expect(wireBody.system).toHaveLength(2);
        expect(wireBody.system![0].cache_control).toEqual({ type: "ephemeral" });
        expect(wireBody.system![1].cache_control).toEqual({ type: "ephemeral" });

        // Also verify through the real Claude request layer (reformater -> anthropic -> limitCacheControls).
        const llmRecords = makeRecords({
            preset: { aiModel: "claude-sonnet-4-5-20250929" },
            secrets: { claudeAPIKey: SECRETS.claudeAPIKey },
        });
        const { registry, calls } = requestHarness(llmRecords, () => json({ content: [{ type: "text", text: "ok" }] }));
        try {
            await runRequest(registry, requestBody({ formated: result.formated.map((entry) => ({ ...entry })) }));
            expect(calls).toHaveLength(1);
            const sent = JSON.parse(calls[0].body);
            expect(getClaudeCacheControls(sent)).toHaveLength(4);
            expect(sent.system).toHaveLength(2);
            expect(sent.system[0].cache_control).toEqual({ type: "ephemeral" });
            expect(sent.system[1].cache_control).toEqual({ type: "ephemeral" });
            expect(sent.messages.filter((m: any) => m.content.some((b: any) => b.cache_control))).toHaveLength(2);
        } finally {
            await registry.dispose();
        }
    });

    it("marks prefixMemory in legacy (no-template) layout both with and without leading static text", async () => {
        const records = storedRecords({
            pages: [makeScene(), makeAlwaysPage()],
        });

        const withStatic = await structuredAssembly({
            greeting: "",
            messages: fiveMessages,
            records,
            template: null,
            db: { mainPrompt: "Legacy rules", automaticCachePoint: true },
        }).run();
        // [0] main, [1] <Previous Conversation>prefixMemory, [2..5] m1..m4, [6] volatile, [7] m5
        expect(withStatic.texts[0]).toBe("Legacy rules");
        expect(withStatic.texts[1]).toContain("<Previous Conversation>");
        expect(withStatic.texts[1]).toContain("Charter | overview: Never break the oath");
        expect(withStatic.texts.at(-2)).toContain("At the gate | location: Lanterns lit");
        expect(markedIndexes(withStatic.formated)).toEqual([0, 1, 4, 5]);

        const withoutStatic = await structuredAssembly({
            greeting: "",
            messages: fiveMessages,
            records,
            template: null,
            db: { mainPrompt: "", automaticCachePoint: true },
        }).run();
        // [0] <Previous Conversation>prefixMemory, [1..4] m1..m4, [5] volatile, [6] m5
        expect(withoutStatic.texts[0]).toContain("Charter | overview: Never break the oath");
        // No leading static marker frees the 4th slot for a third history marker (total = 4).
        expect(markedIndexes(withoutStatic.formated)).toEqual([0, 2, 3, 4]);
    });

    it("preserves prefixMemory cache points across sendChatAsSystem and cloning editRequest hooks, both with and without a memory card", async () => {
        for (const hasMemoryCard of [true, false]) {
            for (const cloneEntries of [false, true]) {
                const records = storedRecords({
                    pages: [makeScene("Gate", "Lanterns lit"), makeAlwaysPage()],
                    threads: [{ id: "t1", title: "Find the key", who: [], state: "open" }],
                });
                const template = hasMemoryCard
                    ? [
                          {
                              type: "plain" as const,
                              type2: "main" as const,
                              role: "system" as const,
                              text: "Stable rules",
                          },
                          { type: "memory" as const },
                          CHAT_CARD,
                      ]
                    : [
                          {
                              type: "plain" as const,
                              type2: "main" as const,
                              role: "system" as const,
                              text: "Stable rules",
                          },
                          CHAT_CARD,
                      ];
                const assembly = structuredAssembly({
                    greeting: "",
                    messages: fiveMessages,
                    records,
                    db: { automaticCachePoint: true },
                    promptSettings: { sendChatAsSystem: true, trimStartNewChat: true },
                    template,
                    editRequest: cloneEntries ? (entries) => entries.map((entry) => ({ ...entry })) : undefined,
                });

                const first = await assembly.run();
                // [0] static, [1] prefixMemory, [2..5] m1..m4 (systemized), [6] volatile, [7] m5 (systemized)
                expect(markedIndexes(first.formated)).toEqual([0, 1, 4, 5]);
                expect(first.texts[1]).toContain("Charter | overview: Never break the oath");
                expect(first.texts.at(-2)).toContain("Gate | location: Lanterns lit");

                // Mutate scene and threads and append a turn: static + prefixMemory prefix stays byte-identical.
                records.pages[0] = makeScene("Courtyard", "Torches burning");
                records.threads[0].title = "Open the vault";
                assembly.chat.message.push(
                    { chatId: "m6", role: "char", data: "Next reply" },
                    { chatId: "m7", role: "user", data: "Next question" },
                );
                const second = await assembly.run();
                expect(markedIndexes(second.formated)).toEqual([0, 1, 6, 7]);
                expect(second.formated.slice(0, 2).map(({ role, content }) => ({ role, content }))).toEqual(
                    first.formated.slice(0, 2).map(({ role, content }) => ({ role, content })),
                );
                expect(second.texts.at(-2)).toContain("Courtyard | location: Torches burning");
                expect(second.texts.at(-2)).toContain("Open the vault (open)");
            }
        }
    });

    it("respects a manual template placing the memory card after chat and does not assign a prefix memory cache point", async () => {
        const records = storedRecords({
            pages: [makeScene(), makeAlwaysPage()],
        });
        const result = await structuredAssembly({
            greeting: "",
            messages: fiveMessages,
            records,
            db: { automaticCachePoint: true },
            template: [
                { type: "plain", type2: "main", role: "system", text: "Stable rules" },
                CHAT_CARD,
                { type: "memory" },
            ],
        }).run();

        // [0] static, [1..4] m1..m4, [5] volatile, [6] m5, [7] memory (after chat)
        expect(result.texts[0]).toBe("Stable rules");
        expect(result.texts.at(-1)).toContain("Charter | overview: Never break the oath");
        expect(result.formated.at(-1)!.cachePoint).toBeUndefined();
        // Keeps static + 3 trailing history entries before volatile (total = 4).
        expect(markedIndexes(result.formated)).toEqual([0, 2, 3, 4]);
    });

    it("keeps automatic cache points disabled when a manual cache template card is present", async () => {
        const records = storedRecords({
            pages: [makeScene(), makeAlwaysPage()],
        });
        const result = await structuredAssembly({
            greeting: "",
            messages: fiveMessages,
            records,
            db: { automaticCachePoint: true },
            template: [
                { type: "plain", type2: "main", role: "system", text: "Stable rules" },
                { type: "cache", name: "Manual", role: "all", depth: 1 },
                { type: "memory" },
                CHAT_CARD,
            ],
        }).run();

        // Only the manual cache card's target (entry 0) is marked; prefixMemory and history remain unmarked.
        expect(markedIndexes(result.formated)).toEqual([0]);
        expect(result.texts[1]).toContain("Charter | overview: Never break the oath");
        expect(result.formated[1].cachePoint).toBeUndefined();
    });

    it("does not mark a RULE_HEADER-only memory entry when only dynamic items exist and keeps static plus three history markers", async () => {
        const messages: Entry[] = [
            { chatId: "m1", role: "user", data: "First user" },
            { chatId: "m2", role: "char", data: "First char" },
            { chatId: "m3", role: "user", data: "Second user" },
            { chatId: "m4", role: "char", data: "Second char" },
            { chatId: "m5", role: "user", data: "Latest user" },
        ];
        // Only scene (dynamic), thread (dynamic), and 1 eligible event inside flowKeyLineEvents=1 (dynamic):
        // nothing reaches longTerm/midTerm, so stable is RULE_HEADER alone (hasPrefixItems=false).
        const records = storedRecords({
            pages: [makeScene()],
            events: [
                anchoredEvent("e1", messages, ["m1", "m2"], {
                    title: "Opening",
                    summary: "Started at the gate.",
                    keyLines: [{ text: "Step forward.", speaker: "Guard" }],
                }),
            ],
            threads: [{ id: "t1", title: "Find the key", who: [], state: "open" }],
        });
        const result = await structuredAssembly({
            greeting: "",
            messages,
            records,
            settings: { windowTurns: 1, flowKeyLineEvents: 1 },
            db: { automaticCachePoint: true },
            template: [
                { type: "plain", type2: "main", role: "system", text: "Stable rules" },
                { type: "memory" },
                CHAT_CARD,
            ],
        }).run();

        // [0] static, [1] RULE_HEADER only, [2] m3, [3] m4, [4] volatile, [5] m5 (m1/m2 covered by e1)
        expect(result.texts[1]).toBe(RULE_HEADER);
        expect(result.formated[1].cachePoint).toBeUndefined();
        expect(result.texts.at(-2)).toContain("At the gate | location: Lanterns lit");
        expect(result.texts.at(-2)).toContain("Step forward.");
        expect(markedIndexes(result.formated)).toEqual([0, 2, 3]);

        // With 4 raw history messages before volatile, all 3 history cache points are used alongside static.
        const fourHistoryResult = await structuredAssembly({
            greeting: "",
            messages: fiveMessages,
            records: storedRecords({
                pages: [makeScene()],
                threads: [{ id: "t1", title: "Find the key", who: [], state: "open" }],
            }),
            settings: { windowTurns: 10 },
            db: { automaticCachePoint: true },
            template: [
                { type: "plain", type2: "main", role: "system", text: "Stable rules" },
                { type: "memory" },
                CHAT_CARD,
            ],
        }).run();
        // [0] static, [1] RULE_HEADER, [2..5] m1..m4, [6] volatile, [7] m5
        expect(fourHistoryResult.texts[1]).toBe(RULE_HEADER);
        expect(fourHistoryResult.formated[1].cachePoint).toBeUndefined();
        expect(markedIndexes(fourHistoryResult.formated)).toEqual([0, 3, 4, 5]);
    });

    it("marks prefixMemory plus three trailing history entries when there is no leading static entry", async () => {
        const records = storedRecords({
            pages: [makeScene(), makeAlwaysPage()],
        });
        const result = await structuredAssembly({
            greeting: "",
            messages: fiveMessages,
            records,
            db: { automaticCachePoint: true },
            template: [{ type: "memory" }, CHAT_CARD],
        }).run();

        // [0] prefixMemory, [1..4] m1..m4, [5] volatile, [6] m5
        expect(result.texts[0]).toContain("Charter | overview: Never break the oath");
        expect(result.texts[5]).toContain("At the gate | location: Lanterns lit");
        expect(markedIndexes(result.formated)).toEqual([0, 2, 3, 4]);
    });

    it("preserves legacy automaticCachePoint behavior when volatileBeforeLastUser is false and for other memory algorithms", async () => {
        const records = storedRecords({
            pages: [makeScene(), makeAlwaysPage()],
        });
        const joinedStructured = await structuredAssembly({
            greeting: "",
            messages: fiveMessages,
            records,
            settings: { volatileBeforeLastUser: false },
            db: { automaticCachePoint: true },
            template: [
                { type: "plain", type2: "main", role: "system", text: "Stable rules" },
                { type: "memory" },
                CHAT_CARD,
            ],
        }).run();
        // Joined card is not split into prefix/volatile, so it gets no prefixMemory cache point (static + 3 history).
        // [0] static, [1] joined card, [2..6] m1..m5
        expect(joinedStructured.formated[1].cachePoint).toBeUndefined();
        expect(markedIndexes(joinedStructured.formated)).toEqual([0, 4, 5, 6]);

        // HypaV3 with automaticCachePoint keeps static + 3 trailing history entries without marking memory.
        const hypaV3 = await contextAssembly({
            greeting: "",
            messages: fiveMessages,
            maxContext: 10000,
            hypaV3: true,
            db: { automaticCachePoint: true, memoryAlgorithmType: "hypaMemoryV3" },
            template: [
                { type: "plain", type2: "main", role: "system", text: "Stable rules" },
                { type: "memory" },
                CHAT_CARD,
            ],
        }).run();
        expect(markedIndexes(hypaV3.formated)).toEqual([0, 4, 5, 6]);

        // Memory disabled keeps static + 3 trailing history entries ([0]=static, [1..5]=m1..m5).
        const noMemory = await contextAssembly({
            greeting: "",
            messages: fiveMessages,
            maxContext: 10000,
            hypaV3: false,
            db: { automaticCachePoint: true, memoryAlgorithmType: "none" },
            template: [
                { type: "plain", type2: "main", role: "system", text: "Stable rules" },
                { type: "memory" },
                CHAT_CARD,
            ],
        }).run();
        expect(markedIndexes(noMemory.formated)).toEqual([0, 3, 4, 5]);
    });

    it("immediately drops suppressed, retracted, and source-edited records from prefixMemory and reclaims the cache slot", async () => {
        const messages: Entry[] = [
            { chatId: "m1", role: "user", data: "Harbor arrival" },
            { chatId: "m2", role: "char", data: "Boarded ferry" },
            { chatId: "m3", role: "user", data: "Bridge crossing" },
            { chatId: "m4", role: "char", data: "Entered gate" },
            { chatId: "m5", role: "user", data: "Next move" },
            { chatId: "m6", role: "char", data: "Standing by" },
            { chatId: "m7", role: "user", data: "Latest question" },
        ];
        const charter = makeAlwaysPage("charter", "Charter", "Binding law");
        const scene = makeScene("Gate", "Lanterns lit");
        const settledEvent = anchoredEvent("e1", messages, ["m1", "m2"], {
            title: "Harbor",
            summary: "Boarded the ferry.",
            createdRevision: 1,
        });
        const recentEvent = anchoredEvent("e2", messages, ["m3", "m4"], {
            title: "Bridge",
            summary: "Entered the gate.",
            keyLines: [{ text: "Hold the rope.", speaker: "Ada" }],
            createdRevision: 2,
        });
        const records = storedRecords({
            pages: [scene, charter],
            events: [settledEvent, recentEvent],
        });
        const assembly = structuredAssembly({
            greeting: "",
            messages,
            records,
            settings: { windowTurns: 1, flowKeyLineEvents: 1 },
            db: { automaticCachePoint: true },
            template: [
                { type: "plain", type2: "main", role: "system", text: "Stable rules" },
                { type: "memory" },
                CHAT_CARD,
            ],
        });

        // Turn 1: Charter (always) + e1 (settled flow) sit in prefixMemory -> static + prefixMemory + 2 history.
        const first = await assembly.run();
        expect(first.texts[1]).toContain("Charter | overview: Binding law");
        expect(first.texts[1]).toContain("Turn 1: (Morning) Harbor: Boarded the ferry.");
        expect(first.formated[1].cachePoint).toBe(true);
        // [0] static, [1] prefixMemory, [2] m5, [3] m6, [4] volatile, [5] m7 (m1..m4 covered by e1/e2)
        expect(markedIndexes(first.formated)).toEqual([0, 1, 2, 3]);

        // Suppress Charter's section and retract e1 -> nothing remains in longTerm; no stale text may leak.
        records.pages[1] = {
            ...charter,
            sections: [{ ...charter.sections[0], suppressed: true }],
        };
        records.events[0] = { ...settledEvent, status: "retracted" };
        // Also edit m3 so e2 becomes stale via reconciliation.
        assembly.chat.message[2].data = "Bridge crossing edited";

        const second = await assembly.run();
        expect(second.texts.join("\n")).not.toContain("Binding law");
        expect(second.texts.join("\n")).not.toContain("Boarded the ferry.");
        expect(second.texts.join("\n")).not.toContain("Entered the gate.");
        // Only scene remains (dynamic) -> stable is RULE_HEADER only, unmarked; 3 history entries get markers.
        expect(second.texts[1]).toBe(RULE_HEADER);
        expect(second.formated[1].cachePoint).toBeUndefined();
        // [0] static, [1] RULE_HEADER, [2..7] m1..m6 (none covered anymore), [8] volatile, [9] m7
        expect(markedIndexes(second.formated)).toEqual([0, 5, 6, 7]);
    });
});

function makeSplitCharacter(id = "ada", title = "Ada", contextMode: MemoryPage["contextMode"] = "always"): MemoryPage {
    const [base] = memoryRecords([id], "placeholder").pages;
    return {
        ...base,
        type: "character",
        title,
        contextMode,
        sections: [
            { ...base.sections[0], heading: "identity", body: "Harbor archivist" },
            { ...base.sections[0], heading: "currentState", body: "Inspecting the sluice gate" },
        ],
        relationships: [],
        entries: [
            {
                id: `${id}-ab`,
                slot: "abilities",
                label: "Cartography",
                text: "Maps tidal channels from memory",
                pinned: true,
                updatedAt: 1,
                provenance: [],
                sources: [],
                locked: false,
            },
            {
                id: `${id}-inv`,
                slot: "inventory",
                label: "Brass Key",
                text: "Unlocks the floodgate control room",
                pinned: true,
                updatedAt: 1,
                provenance: [],
                sources: [],
                locked: false,
            },
            {
                id: `${id}-cond`,
                slot: "condition",
                label: "Fatigue",
                text: "Drenched from rain",
                pinned: true,
                updatedAt: 1,
                provenance: [],
                sources: [],
                locked: false,
            },
        ],
    };
}

describe("split character fragment verification, context reports, and preview indexing", () => {
    const cardStage = (report: { memory?: { stages?: readonly { stage: string; reason: string }[] } }) =>
        report.memory?.stages?.find(({ stage }) => stage === "card");

    it("strips all fragment tags, marks the split character verified, and indexes both stable and volatile in memoryBlock", async () => {
        const ada = makeSplitCharacter("ada", "Ada", "always");
        const result = await structuredAssembly({
            greeting: "",
            messages: fiveMessages,
            records: storedRecords({ pages: [ada], stage: ["ada"] }),
            settings: { laneTargets: { flow: 0, pages: 0, events: 0, evidence: 0, threads: 0 } },
            template: [
                { type: "plain", type2: "main", role: "system", text: "System prompt" },
                { type: "memory" },
                CHAT_CARD,
            ],
        }).run();

        expect(result.texts.join("\n")).not.toContain("[m:");
        expect(result.texts[1]).toContain("Ada | identity: Harbor archivist | abilities: - Cartography:");
        expect(result.texts[1]).toContain("Ada | inventory: - Brass Key:");
        expect(result.texts.at(-2)).toContain("Ada | currentState: Inspecting the sluice gate | condition: - Fatigue:");
        // [0] static, [1] stable memory, [2..5] m1..m4, [6] volatile memory, [7] m5
        expect(result.memoryBlock).toEqual([1, 6]);

        const parsed = parseContextReport(result.report);
        expect(parsed).not.toBeNull();
        expect(cardStage(parsed!)).toEqual({ stage: "card", reason: "verified" });
        expect(parsed!.memory?.coverage).toBe("covered");
        expect(parsed!.memory?.items).toEqual([
            expect.objectContaining({
                id: "ada",
                kind: "page",
                lane: "required",
                verified: true,
                slots: expect.objectContaining({
                    included: ["identity", "currentState", "condition", "abilities", "inventory"],
                }),
            }),
        ]);
    });

    it.each([
        { label: "split character alone", withExtraThread: false },
        { label: "split character alongside another surviving item", withExtraThread: true },
    ])(
        "reports partial verification, narrows slots.included, and parses cleanly across partial and total fragment drops ($label)",
        async ({ withExtraThread }) => {
            const ada = makeSplitCharacter("ada", "Ada", "always");
            const records = storedRecords({
                pages: [ada],
                stage: ["ada"],
                threads: withExtraThread ? [{ id: "t1", title: "Repair the gate", who: [], state: "open" }] : [],
            });
            const baseOptions = {
                greeting: "",
                messages: fiveMessages,
                records,
                settings: {
                    laneTargets: { flow: 0, pages: 0, events: 0, evidence: 0, threads: withExtraThread ? 300 : 0 },
                },
                template: [
                    { type: "plain", type2: "main", role: "system", text: "System prompt" },
                    { type: "memory" },
                    CHAT_CARD,
                ] as Options["template"],
            };

            // Case 1: editRequest drops volatile while stable survives.
            const droppedVolatile = await structuredAssembly({
                ...baseOptions,
                editRequest: (entries) => entries.filter((entry) => !entry.content.includes("[m:ada#dynamic]")),
            }).run();
            expect(droppedVolatile.texts.join("\n")).not.toContain("[m:");
            expect(droppedVolatile.memoryBlock).toEqual([1]);
            const parsedDropVolatile = parseContextReport(droppedVolatile.report);
            expect(parsedDropVolatile).not.toBeNull();
            expect(cardStage(parsedDropVolatile!)).toEqual({ stage: "card", reason: "partial" });
            expect(parsedDropVolatile!.memory?.coverage).toBe("unknown");
            const adaDropVolatile = parsedDropVolatile!.memory!.items!.find(({ id }) => id === "ada")!;
            expect(adaDropVolatile.verified).toBe(false);
            expect(adaDropVolatile.slots?.included).toEqual(["identity", "abilities", "inventory"]);

            // Case 2: editRequest drops stable while volatile survives.
            const droppedStable = await structuredAssembly({
                ...baseOptions,
                editRequest: (entries) => entries.filter((entry) => !entry.content.includes("[m:ada#longTerm]")),
            }).run();
            expect(droppedStable.texts.join("\n")).not.toContain("[m:");
            // Stable entry removed -> volatile shifts one index earlier ([0]=static, [1..4]=m1..m4, [5]=volatile, [6]=m5).
            expect(droppedStable.memoryBlock).toEqual([5]);
            const parsedDropStable = parseContextReport(droppedStable.report);
            expect(parsedDropStable).not.toBeNull();
            expect(cardStage(parsedDropStable!)).toEqual({ stage: "card", reason: "partial" });
            expect(parsedDropStable!.memory?.coverage).toBe("unknown");
            const adaDropStable = parsedDropStable!.memory!.items!.find(({ id }) => id === "ada")!;
            expect(adaDropStable.verified).toBe(false);
            expect(adaDropStable.slots?.included).toEqual(["currentState", "condition"]);

            // Case 3: editRequest drops only the midTerm line inside stable (longTerm + dynamic survive).
            const droppedMidTermLine = await structuredAssembly({
                ...baseOptions,
                editRequest: (entries) =>
                    entries.map((entry) => ({
                        ...entry,
                        content: entry.content
                            .split("\n")
                            .filter((line) => !line.includes("[m:ada#midTerm]"))
                            .join("\n"),
                    })),
            }).run();
            expect(droppedMidTermLine.texts.join("\n")).not.toContain("[m:");
            expect(droppedMidTermLine.memoryBlock).toEqual([1, 6]);
            const parsedDropMid = parseContextReport(droppedMidTermLine.report);
            expect(parsedDropMid).not.toBeNull();
            expect(cardStage(parsedDropMid!)).toEqual({ stage: "card", reason: "partial" });
            const adaDropMid = parsedDropMid!.memory!.items!.find(({ id }) => id === "ada")!;
            expect(adaDropMid.verified).toBe(false);
            expect(adaDropMid.slots?.included).toEqual(["identity", "currentState", "condition", "abilities"]);

            // Case 4: editRequest drops every memory entry (zero fragments survive).
            const droppedAll = await structuredAssembly({
                ...baseOptions,
                editRequest: (entries) => entries.filter((entry) => entry.memo !== "supaMemory"),
            }).run();
            expect(droppedAll.texts.join("\n")).not.toContain("[m:");
            expect(droppedAll.memoryBlock).toEqual([]);
            const parsedDropAll = parseContextReport(droppedAll.report);
            expect(parsedDropAll).not.toBeNull();
            expect(cardStage(parsedDropAll!)).toEqual({ stage: "card", reason: "notVerified" });
            const adaDropAll = parsedDropAll!.memory!.items!.find(({ id }) => id === "ada")!;
            expect(adaDropAll.verified).toBe(false);
            expect(adaDropAll.slots?.included).toEqual([]);
        },
    );

    it("narrows slots.included and reports partial when final token recheck clears the stable memory entry", async () => {
        const ada = makeSplitCharacter("ada", "Ada", "always");
        const assembly = structuredAssembly({
            greeting: "",
            messages: [],
            maxContext: 1200,
            records: storedRecords({ pages: [ada], stage: ["ada"] }),
            settings: {
                requiredCap: 500,
                laneTargets: { flow: 0, pages: 0, events: 0, evidence: 0, threads: 0 },
            },
            template: [{ type: "memory" }, CHAT_CARD],
            // Mark only the stable memory entry removable and add non-removable padding so final token recheck
            // clears stable after takeItemTags while leaving volatile intact.
            editRequest: (entries) => [
                ...entries.map((entry) =>
                    entry.content.includes("[m:ada#longTerm]")
                        ? { ...entry, removable: true }
                        : { ...entry, removable: false },
                ),
                { role: "system", content: "P".repeat(900), removable: false },
            ],
        });
        assembly.chat.firstMessageDisabled = true;
        const result = await assembly.run();

        expect(result.texts.join("\n")).not.toContain("[m:");
        expect(result.texts.join("\n")).not.toContain("Harbor archivist");
        expect(result.texts.join("\n")).toContain("Inspecting the sluice gate");

        const parsed = parseContextReport(result.report);
        expect(parsed).not.toBeNull();
        expect(cardStage(parsed!)).toEqual({ stage: "card", reason: "partial" });
        expect(parsed!.memory?.items).toEqual([
            expect.objectContaining({
                id: "ada",
                verified: false,
                slots: expect.objectContaining({
                    included: ["currentState", "condition"],
                }),
            }),
        ]);
        // Only the surviving volatile entry is referenced by memoryBlock.
        expect(result.memoryBlock).toHaveLength(1);
        expect(result.texts[result.memoryBlock![0]]).toContain("Inspecting the sluice gate");
    });

    it("verifies and strips tags for a character with only unaware secret knowledge and zero stored slots", async () => {
        const [holderBase, ghostBase] = memoryRecords(["holder", "ghost"], "placeholder").pages;
        const holder: MemoryPage = {
            ...holderBase,
            type: "character",
            title: "Holder",
            contextMode: "auto",
            sections: [{ ...holderBase.sections[0], heading: "currentState", body: "Guarding" }],
            entries: [],
            relationships: [],
        };
        const ghost: MemoryPage = {
            ...ghostBase,
            type: "character",
            title: "Ghost",
            contextMode: "always",
            sections: [],
            entries: [],
            relationships: [],
        };
        const secret: MemoryFact = {
            id: "f1",
            fact: "The bridge cables are cut",
            visibility: "secret",
            holders: [{ pageId: "holder", stance: "knows" }],
            quote: "The bridge cables are cut",
            provenance: [],
            sources: [],
            locked: false,
            updatedAt: 1,
        };
        const records = storedRecords({
            pages: [holder, ghost],
            facts: [secret],
            stage: ["holder", "ghost"],
        });

        const survived = await structuredAssembly({
            greeting: "",
            messages: fiveMessages,
            records,
            settings: { laneTargets: { flow: 0, pages: 0, events: 0, evidence: 0, threads: 0 } },
            template: [{ type: "memory" }, CHAT_CARD],
        }).run();
        expect(survived.texts.join("\n")).not.toContain("[m:");
        expect(survived.texts.join("\n")).toContain('Ghost | does not know: "The bridge cables are cut"');
        const parsedSurvived = parseContextReport(survived.report);
        expect(parsedSurvived).not.toBeNull();
        expect(cardStage(parsedSurvived!)).toEqual({ stage: "card", reason: "verified" });
        expect(parsedSurvived!.memory?.items).toEqual([
            expect.objectContaining({
                id: "ghost",
                verified: true,
                slots: expect.objectContaining({ included: [] }),
            }),
        ]);

        const dropped = await structuredAssembly({
            greeting: "",
            messages: fiveMessages,
            records,
            settings: { laneTargets: { flow: 0, pages: 0, events: 0, evidence: 0, threads: 0 } },
            template: [{ type: "memory" }, CHAT_CARD],
            editRequest: (entries) => entries.filter((entry) => !entry.content.includes("[m:ghost#dynamic]")),
        }).run();
        const parsedDropped = parseContextReport(dropped.report);
        expect(parsedDropped).not.toBeNull();
        expect(cardStage(parsedDropped!)).toEqual({ stage: "card", reason: "notVerified" });
        expect(parsedDropped!.memory?.items).toEqual([
            expect.objectContaining({
                id: "ghost",
                verified: false,
                slots: expect.objectContaining({ included: [] }),
            }),
        ]);
    });

    it("keeps classic unsplit verification and single memoryBlock entry when volatileBeforeLastUser is false", async () => {
        const ada = makeSplitCharacter("ada", "Ada", "always");
        const result = await structuredAssembly({
            greeting: "",
            messages: fiveMessages,
            records: storedRecords({ pages: [ada], stage: ["ada"] }),
            settings: {
                volatileBeforeLastUser: false,
                laneTargets: { flow: 0, pages: 0, events: 0, evidence: 0, threads: 0 },
            },
            template: [
                { type: "plain", type2: "main", role: "system", text: "System prompt" },
                { type: "memory" },
                CHAT_CARD,
            ],
        }).run();

        expect(result.texts.join("\n")).not.toContain("[m:");
        expect(result.memoryBlock).toEqual([1]);
        expect(result.texts[1]).toContain(
            "Ada | identity: Harbor archivist | currentState: Inspecting the sluice gate",
        );
        const parsed = parseContextReport(result.report);
        expect(parsed).not.toBeNull();
        expect(cardStage(parsed!)).toEqual({ stage: "card", reason: "verified" });
        expect(parsed!.memory?.items).toEqual([
            expect.objectContaining({
                id: "ada",
                verified: true,
                slots: expect.objectContaining({
                    included: ["identity", "currentState", "condition", "abilities", "inventory"],
                }),
            }),
        ]);
    });
});
