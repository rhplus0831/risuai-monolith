// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseContextReport } from "../../../shared/contextReport.ts";
import type { loreBook, Message } from "../../../shared/database.ts";
import { createHypaV3Preset } from "../../../shared/hypaV3Presets.ts";
import { activateLore } from "../../../shared/lore/activation.ts";
import { hasDynamicSlot, insertDynamicSlotBeforeLastTurn } from "../../../shared/prompt.ts";
import { resolveModelInfo } from "../../../shared/llm/models.ts";
import type { OpenAIChat } from "../../../shared/openai.ts";
import type { MemoryEvent, MemoryFact, MemoryPage } from "../../../shared/structuredMemory.ts";
import { messageSourceHash } from "../data/memoryStore.ts";
import { getClaudeCacheControls, limitCacheControls } from "../llm/claudeObserver.ts";
import { assemblePrompt, type AssemblyMemoryJob } from "../prompt/assemble.ts";
import type { LoreSnapshot } from "../prompt/lorePlacement.ts";
import type { PlacementPolicy, PlacementSnapshot } from "../prompt/memory/structured/placementState.ts";
import type { MemoryRecords } from "../prompt/memory/structured/step.ts";
import {
    CHAT_CARD,
    contextAssembly,
    countPromptTokens,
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
        useDynamicSlot?: boolean;
        placement?: { previous?: PlacementSnapshot; now?: number; policy?: Partial<PlacementPolicy> };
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
            ...(options.placement ? { placement: options.placement } : {}),
        },
    };
    const wantDynamic = options.useDynamicSlot ?? true;
    const baseTemplate = options.template ?? [{ type: "memory" as const }, CHAT_CARD];
    let template = wantDynamic ? insertDynamicSlotBeforeLastTurn(baseTemplate) : options.template;
    if (wantDynamic && Array.isArray(template) && !hasDynamicSlot(template)) {
        template = [...template, { type: "dynamic" as const }];
    }
    return contextAssembly({
        ...options,
        template,
        maxContext: options.maxContext ?? 10000,
        hypaV3: true,
        memoryJob: job,
        db: {
            preferDynamicSlot: wantDynamic,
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

    it("keeps legacy (no-template) layout unsplit when preferDynamicSlot is false and refuses it when preferDynamicSlot is true", async () => {
        const records = storedRecords({
            pages: [makeScene(), makeAlwaysPage()],
        });

        const refused = await assemblePrompt(
            structuredAssembly({
                greeting: "",
                messages: fiveMessages,
                records,
                useDynamicSlot: false,
                template: null,
                db: { preferDynamicSlot: true, mainPrompt: "Legacy rules", automaticCachePoint: true },
            }).host,
            {
                chatAdditonalTokens: 3,
                continue: false,
                generationId: "legacy-mismatch",
                stageTimings: { stage1Duration: 0, stage2Duration: 0 },
            },
        );
        expect(refused).toMatchObject({ type: "alert", code: "dynamicSlotPreferenceMismatch" });

        const withStatic = await structuredAssembly({
            greeting: "",
            messages: fiveMessages,
            records,
            useDynamicSlot: false,
            template: null,
            db: { preferDynamicSlot: false, mainPrompt: "Legacy rules", automaticCachePoint: true },
        }).run();
        // Legacy no-template layout has no dynamic slot, so memory stays joined in one card.
        expect(withStatic.texts[0]).toBe("Legacy rules");
        expect(withStatic.texts[1]).toContain("<Previous Conversation>");
        expect(withStatic.texts[1]).toContain("Charter | overview: Never break the oath");
        expect(withStatic.texts[1]).toContain("At the gate | location: Lanterns lit");
        expect(markedIndexes(withStatic.formated)).toEqual([0, 4, 5, 6]);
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

    it("omits empty prefix memory when only dynamic items exist, delivers RULE_HEADER once in volatile, and keeps static plus history markers", async () => {
        const messages: Entry[] = [
            { chatId: "m1", role: "user", data: "First user" },
            { chatId: "m2", role: "char", data: "First char" },
            { chatId: "m3", role: "user", data: "Second user" },
            { chatId: "m4", role: "char", data: "Second char" },
            { chatId: "m5", role: "user", data: "Latest user" },
        ];
        // Only scene (dynamic), thread (dynamic), and 1 eligible event inside flowKeyLineEvents=1 (dynamic):
        // nothing reaches longTerm/midTerm, so stable is empty and RULE_HEADER leads volatile once.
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

        // [0] static, [1] m3, [2] m4, [3] volatile (with RULE_HEADER), [4] m5 (m1/m2 covered by e1)
        expect(result.texts.join("\n").split(RULE_HEADER)).toHaveLength(2);
        expect(result.texts.at(-2)).toContain(RULE_HEADER);
        expect(result.texts.at(-2)).toContain("At the gate | location: Lanterns lit");
        expect(result.texts.at(-2)).toContain("Step forward.");
        expect(markedIndexes(result.formated)).toEqual([0, 1, 2]);
        expect(result.report.memory?.placement).toEqual({ action: "none", midTermIncluded: false });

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
        // [0] static, [1..4] m1..m4, [5] volatile (with RULE_HEADER), [6] m5
        expect(fourHistoryResult.texts.at(-2)).toContain(RULE_HEADER);
        expect(fourHistoryResult.formated[5].cachePoint).toBeUndefined();
        expect(markedIndexes(fourHistoryResult.formated)).toEqual([0, 2, 3, 4]);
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

    it("preserves legacy automaticCachePoint behavior when no dynamic slot is present and for other memory algorithms", async () => {
        const records = storedRecords({
            pages: [makeScene(), makeAlwaysPage()],
        });
        const joinedStructured = await structuredAssembly({
            greeting: "",
            messages: fiveMessages,
            records,
            useDynamicSlot: false,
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
        // Only scene remains (dynamic) -> no prefix memory message is emitted; 3 history entries get markers.
        expect(second.texts.at(-2)).toContain(RULE_HEADER);
        expect(second.formated[7].cachePoint).toBeUndefined();
        // [0] static, [1..6] m1..m6 (none covered anymore), [7] volatile (with RULE_HEADER), [8] m7
        expect(markedIndexes(second.formated)).toEqual([0, 4, 5, 6]);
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
        expect(result.texts[1]).not.toContain("Ada | inventory: - Brass Key:");
        expect(result.texts.at(-3)).toContain("Ada | inventory: - Brass Key:");
        expect(result.texts.at(-2)).toContain("Ada | currentState: Inspecting the sluice gate | condition: - Fatigue:");
        // [0] static, [1] longTerm memory, [2..5] m1..m4, [6] midTerm memory, [7] volatile memory, [8] m5
        expect(result.memoryBlock).toEqual([1, 6, 7]);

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

            // Case 1: editRequest drops volatile while longTerm and midTerm survive.
            const droppedVolatile = await structuredAssembly({
                ...baseOptions,
                editRequest: (entries) => entries.filter((entry) => !entry.content.includes("[m:ada#dynamic]")),
            }).run();
            expect(droppedVolatile.texts.join("\n")).not.toContain("[m:");
            expect(droppedVolatile.memoryBlock).toEqual([1, 6]);
            const parsedDropVolatile = parseContextReport(droppedVolatile.report);
            expect(parsedDropVolatile).not.toBeNull();
            expect(cardStage(parsedDropVolatile!)).toEqual({ stage: "card", reason: "partial" });
            expect(parsedDropVolatile!.memory?.coverage).toBe("unknown");
            expect(parsedDropVolatile!.memory).not.toHaveProperty("dynamic");
            const adaDropVolatile = parsedDropVolatile!.memory!.items!.find(({ id }) => id === "ada")!;
            expect(adaDropVolatile.verified).toBe(false);
            expect(adaDropVolatile.slots?.included).toEqual(["identity", "abilities", "inventory"]);

            // Case 2: editRequest drops longTerm and midTerm entries while volatile survives.
            const droppedStable = await structuredAssembly({
                ...baseOptions,
                editRequest: (entries) =>
                    entries.filter(
                        (entry) =>
                            !entry.content.includes("[m:ada#longTerm]") && !entry.content.includes("[m:ada#midTerm]"),
                    ),
            }).run();
            expect(droppedStable.texts.join("\n")).not.toContain("[m:");
            // longTerm + midTerm removed -> volatile shifts earlier ([0]=static, [1..4]=m1..m4, [5]=volatile, [6]=m5).
            expect(droppedStable.memoryBlock).toEqual([5]);
            const parsedDropStable = parseContextReport(droppedStable.report);
            expect(parsedDropStable).not.toBeNull();
            expect(cardStage(parsedDropStable!)).toEqual({ stage: "card", reason: "partial" });
            expect(parsedDropStable!.memory?.coverage).toBe("unknown");
            expect(parsedDropStable!.memory).not.toHaveProperty("dynamic");
            const adaDropStable = parsedDropStable!.memory!.items!.find(({ id }) => id === "ada")!;
            expect(adaDropStable.verified).toBe(false);
            expect(adaDropStable.slots?.included).toEqual(["currentState", "condition"]);

            // Case 3: editRequest drops only the midTerm entry (longTerm + dynamic survive).
            const droppedMidTermLine = await structuredAssembly({
                ...baseOptions,
                editRequest: (entries) => entries.filter((entry) => !entry.content.includes("[m:ada#midTerm]")),
            }).run();
            expect(droppedMidTermLine.texts.join("\n")).not.toContain("[m:");
            expect(droppedMidTermLine.memoryBlock).toEqual([1, 6]);
            const parsedDropMid = parseContextReport(droppedMidTermLine.report);
            expect(parsedDropMid).not.toBeNull();
            expect(cardStage(parsedDropMid!)).toEqual({ stage: "card", reason: "partial" });
            expect(parsedDropMid!.memory).not.toHaveProperty("dynamic");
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
            expect(parsedDropAll!.memory).not.toHaveProperty("dynamic");
            expect(cardStage(parsedDropAll!)).toEqual({ stage: "card", reason: "notVerified" });
            const adaDropAll = parsedDropAll!.memory!.items!.find(({ id }) => id === "ada")!;
            expect(adaDropAll.verified).toBe(false);
            expect(adaDropAll.slots?.included).toEqual([]);
        },
    );

    it("counts the volatile card part as sent, also in a copied prompt, and gives no count once a hook rewrote it", async () => {
        const copy = (entries: OpenAIChat[]): OpenAIChat[] => JSON.parse(JSON.stringify(entries));
        const rewrite = (entries: OpenAIChat[]) => {
            const entry = entries.find(({ content }) => content.includes("[m:ada#dynamic]"))!;
            entry.content = entry.content.replace("Inspecting", "Repairing");
            return entries;
        };
        const send = async (editRequest?: Options["editRequest"]) => {
            const assembly = structuredAssembly({
                greeting: "",
                messages: fiveMessages,
                records: storedRecords({ pages: [makeSplitCharacter()], stage: ["ada"] }),
                template: [{ type: "memory" }, CHAT_CARD],
                editRequest,
            });
            const { formated, texts, report } = await assembly.run();
            // [0] longTerm memory, [1..4] m1..m4, [5] midTerm memory, [6] volatile memory, [7] m5
            expect(texts[0]).toContain("Harbor archivist");
            expect(texts[5]).toContain("Brass Key");
            return { formated, sent: texts[6], memory: report.memory!, tokenizer: assembly.host.tokenizer };
        };

        for (const editRequest of [undefined, copy]) {
            const { formated, sent, memory, tokenizer } = await send(editRequest);
            expect(sent).toContain("Inspecting the sluice gate");
            expect(memory.dynamic).toBe(await countPromptTokens(tokenizer, [formated[5], formated[6]]));
            expect(memory.tokens).toBe(await countPromptTokens(tokenizer, [formated[0], formated[5], formated[6]]));
        }
        for (const editRequest of [rewrite, (entries: OpenAIChat[]) => rewrite(copy(entries))]) {
            const { sent, memory } = await send(editRequest);
            expect(sent).toContain("Repairing the sluice gate");
            expect(memory).not.toHaveProperty("dynamic");
        }
    });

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
            // Mark only the prefix memory entries removable and add non-removable padding so final token recheck
            // clears longTerm and midTerm after takeItemTags while leaving volatile intact.
            editRequest: (entries) => [
                ...entries.map((entry) =>
                    entry.content.includes("[m:ada#longTerm]") || entry.content.includes("[m:ada#midTerm]")
                        ? { ...entry, removable: true }
                        : { ...entry, removable: false },
                ),
                { role: "system", content: "P".repeat(1000), removable: false },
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

    it("keeps classic unsplit verification and single memoryBlock entry when no dynamic slot is present", async () => {
        const ada = makeSplitCharacter("ada", "Ada", "always");
        const result = await structuredAssembly({
            greeting: "",
            messages: fiveMessages,
            records: storedRecords({ pages: [ada], stage: ["ada"] }),
            useDynamicSlot: false,
            settings: {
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

describe("structured memory raw history buffer and final token recheck", () => {
    const rawMemos = (formated: readonly OpenAIChat[]) =>
        formated
            .filter((entry) => entry.memo && entry.memo !== "supaMemory" && entry.memo !== "NewChat")
            .map((e) => e.memo);

    it("keeps raw history append-only across consecutive assembled sends and batch-trims once over rawBufferMaxTokens", async () => {
        const allMessages: Entry[] = [
            { chatId: "m1", role: "user", data: "Turn 1 user text AAAAAAAA" }, // 25 + 3 = 28
            { chatId: "m2", role: "char", data: "Turn 1 char text BBBBBBBB" }, // 28
            { chatId: "m3", role: "user", data: "Turn 2 user text CCCCCCCC" }, // 28
            { chatId: "m4", role: "char", data: "Turn 2 char text DDDDDDDD" }, // 28
            { chatId: "m5", role: "user", data: "Turn 3 user text EEEEEEEE" }, // 28
            { chatId: "m6", role: "char", data: "Turn 3 char text FFFFFFFF" }, // 28
            { chatId: "m7", role: "user", data: "Turn 4 user text GGGGGGGG" }, // 28
            { chatId: "m8", role: "char", data: "Turn 4 char text HHHHHHHH" }, // 28
            { chatId: "m9", role: "user", data: "Turn 5 user text IIIIIIII" }, // 28
        ];
        const policy: Partial<PlacementPolicy> = { rawBufferMaxTokens: 120, rawBufferLowWaterTokens: 0 };
        const records = storedRecords({ pages: [makeScene(), makeAlwaysPage()] });
        const template: Options["template"] = [
            { type: "plain", type2: "main", role: "system", text: "Stable rules" },
            { type: "memory" },
            CHAT_CARD,
        ];

        // Turn 1: m1..m3, none covered yet.
        const t1 = await structuredAssembly({
            greeting: "",
            messages: allMessages.slice(0, 3),
            records,
            settings: { windowTurns: 1 },
            placement: { policy },
            db: { automaticCachePoint: true },
            template,
        }).run();
        expect(rawMemos(t1.formated)).toEqual(["m1", "m2", "m3"]);
        expect(t1.memoryPlacement?.rawBufferAnchorId).toBe("m1");
        expect(t1.memoryPlacement?.rawBufferTokens).toBe(0);

        // Turn 2: e1 covers m1/m2 (56 <= 120) -> prefix [static, prefixMemory, m1, m2] stays byte-identical!
        const e1 = anchoredEvent("e1", allMessages, ["m1", "m2"], { title: "E1", summary: "Turn 1." });
        records.events.push(e1);
        const t2 = await structuredAssembly({
            greeting: "",
            messages: allMessages.slice(0, 5),
            records,
            settings: { windowTurns: 1 },
            placement: { previous: t1.memoryPlacement, policy },
            db: { automaticCachePoint: true },
            template,
        }).run();
        expect(rawMemos(t2.formated)).toEqual(["m1", "m2", "m3", "m4", "m5"]);
        expect(t2.formated.slice(0, 4).map(({ role, content }) => ({ role, content }))).toEqual(
            t1.formated.slice(0, 4).map(({ role, content }) => ({ role, content })),
        );
        expect(t2.memoryPlacement?.rawBufferAnchorId).toBe("m1");
        expect(t2.memoryPlacement?.rawBufferTokens).toBe(56);
        expect(t2.memoryPlacement?.rawBufferTrimmed).toBe(false);

        // Turn 3: e1 + e2 cover m1..m4 (112 <= 120) -> still append-only!
        const e2 = anchoredEvent("e2", allMessages, ["m3", "m4"], { title: "E2", summary: "Turn 2." });
        records.events.push(e2);
        const t3 = await structuredAssembly({
            greeting: "",
            messages: allMessages.slice(0, 7),
            records,
            settings: { windowTurns: 1 },
            placement: { previous: t2.memoryPlacement, policy },
            db: { automaticCachePoint: true },
            template,
        }).run();
        expect(rawMemos(t3.formated)).toEqual(["m1", "m2", "m3", "m4", "m5", "m6", "m7"]);
        expect(t3.memoryPlacement?.rawBufferTokens).toBe(112);
        expect(t3.memoryPlacement?.rawBufferTrimmed).toBe(false);

        // Turn 4: e1 + e2 + e3 cover m1..m6 (168 > 120) -> ONE batch trim resets cleanly to window.start (m7..m9)!
        const e3 = anchoredEvent("e3", allMessages, ["m5", "m6"], { title: "E3", summary: "Turn 3." });
        records.events.push(e3);
        const t4 = await structuredAssembly({
            greeting: "",
            messages: allMessages,
            records,
            settings: { windowTurns: 1 },
            placement: { previous: t3.memoryPlacement, policy },
            db: { automaticCachePoint: true },
            template,
        }).run();
        expect(rawMemos(t4.formated)).toEqual(["m7", "m8", "m9"]);
        expect(t4.memoryPlacement?.rawBufferAnchorId).toBe("m7");
        expect(t4.memoryPlacement?.rawBufferTokens).toBe(0);
        expect(t4.memoryPlacement?.rawBufferTrimmed).toBe(true);
        expect(t4.memoryPlacement?.rawBufferTrimCount).toBe(1);
    });

    it("clears buffered covered entries before uncovered entries during final token recheck, keeping gapTokens 0 and updating memoryPlacement", async () => {
        // windowTurns=1 protects [m5, m6, m7]. m1 & m2 are covered & buffered; m3 & m4 are uncovered removable!
        const messages: Entry[] = [
            { chatId: "m1", role: "user", data: "A".repeat(40) }, // 43 tokens, buffered covered
            { chatId: "m2", role: "char", data: "B".repeat(40) }, // 43 tokens, buffered covered
            { chatId: "m3", role: "user", data: "C".repeat(40) }, // 43 tokens, uncovered removable
            { chatId: "m4", role: "char", data: "D".repeat(40) }, // 43 tokens, uncovered removable
            { chatId: "m5", role: "user", data: "E".repeat(40) }, // protected window
            { chatId: "m6", role: "char", data: "F".repeat(40) }, // protected window
            { chatId: "m7", role: "user", data: "G".repeat(40) }, // protected window
        ];
        const e1 = anchoredEvent("e1", messages, ["m1", "m2"], { title: "E1", summary: "Early turn." });
        const records = storedRecords({ pages: [makeAlwaysPage()], events: [e1] });
        const previous: PlacementSnapshot = {
            prefixItems: [],
            laneOrders: {},
            prefixTokens: 0,
            prefixFlowCount: 0,
            committedAt: 1,
            compactionCount: 0,
            rebuilt: false,
            rawBufferAnchorId: "m1",
            rawBufferTokens: 0,
            rawBufferTrimCount: 0,
            rawBufferTrimmed: false,
        };
        const baseOptions = {
            greeting: "",
            messages,
            records,
            maxContext: 1000,
            settings: {
                windowTurns: 1,
                laneTargets: { flow: 200, pages: 0, events: 0, evidence: 0, threads: 0 },
            },
            placement: { previous, policy: { rawBufferMaxTokens: 500, coalesceMaintenance: false } },
            template: [
                { type: "plain" as const, type2: "main" as const, role: "system" as const, text: "Rules" },
                { type: "memory" as const },
                CHAT_CARD,
            ],
        };

        const baseline = await structuredAssembly(baseOptions).run();
        expect(rawMemos(baseline.formated)).toEqual(["m1", "m2", "m3", "m4", "m5", "m6", "m7"]);
        expect(baseline.memoryPlacement?.rawBufferAnchorId).toBe("m1");
        expect(baseline.memoryPlacement?.rawBufferTokens).toBe(86);
        const promptBudgetBase = 1000 - 10; // maxContext - maxResponse
        const headroom = promptBudgetBase - baseline.report.input;

        // Case 1: Late toolSchemaTokens exceeds budget by 30 -> recheck clears ONLY m1 (buffered, 43 tokens).
        // Uncovered m3/m4 survive, lateGapTokens === 0, coverage === "covered", placement updates to anchor m2 & 43 tokens!
        const partialAssembly = structuredAssembly(baseOptions);
        partialAssembly.host.toolSchemaTokens = async () => headroom + 30;
        const partial = await partialAssembly.run();
        expect(rawMemos(partial.formated)).toEqual(["m2", "m3", "m4", "m5", "m6", "m7"]);
        expect(partial.report.memory?.gapTokens).toBe(0);
        expect(partial.report.memory?.coverage).toBe("covered");
        expect(partial.memoryPlacement?.rawBufferAnchorId).toBe("m2");
        expect(partial.memoryPlacement?.rawBufferTokens).toBe(43);

        // Case 2: Late insertedMessages exceeds budget by 80 -> recheck clears BOTH buffered m1 & m2 (86 tokens).
        // Uncovered m3/m4 STILL survive, gapTokens === 0, coverage === "covered", placement updates to anchor m3 & 0 tokens!
        const bothAssembly = structuredAssembly(baseOptions);
        bothAssembly.host.insertedMessages = [{ role: "system", content: "X".repeat(headroom + 80 - 3) }];
        const both = await bothAssembly.run();
        expect(rawMemos(both.formated)).toEqual(["m3", "m4", "m5", "m6", "m7"]);
        expect(both.report.memory?.gapTokens).toBe(0);
        expect(both.report.memory?.coverage).toBe("covered");
        expect(both.memoryPlacement?.rawBufferAnchorId).toBe("m3");
        expect(both.memoryPlacement?.rawBufferTokens).toBe(0);

        // Case 3: Late depth_prompt exceeds budget by 100 -> recheck clears m1, m2 (0 gap) AND uncovered m3 (43 gap)!
        // gapTokens === 43, coverage === "gap", placement updates to anchor m4 & 0 tokens (never negative)!
        const overIntoUncovered = await structuredAssembly({
            ...baseOptions,
            character: { depth_prompt: { depth: 0, prompt: "Z".repeat(headroom + 100 - 3) } },
        }).run();
        expect(rawMemos(overIntoUncovered.formated)).toEqual(["m4", "m5", "m6", "m7"]);
        expect(overIntoUncovered.report.memory?.gapTokens).toBe(43);
        expect(overIntoUncovered.report.memory?.coverage).toBe("gap");
        expect(overIntoUncovered.memoryPlacement?.rawBufferAnchorId).toBe("m4");
        expect(overIntoUncovered.memoryPlacement?.rawBufferTokens).toBe(0);
    });

    it("preserves bufferedCoveredEntries priority and accurate gap accounting across sendChatAsSystem merges and cloning editRequest hooks", async () => {
        // Put uncovered m0 BEFORE buffered m1 & m2 to prove recheck clears buffered m1/m2 BEFORE older uncovered m0!
        const messages: Entry[] = [
            { chatId: "m0", role: "user", data: "U0".padEnd(40, "0") }, // 43 tokens, uncovered removable
            { chatId: "m1", role: "user", data: "B1".padEnd(40, "1") }, // 43 tokens, buffered covered
            { chatId: "m2", role: "char", data: "B2".padEnd(40, "2") }, // 43 tokens, buffered covered
            { chatId: "m3", role: "user", data: "W1".padEnd(40, "3") }, // protected window
            { chatId: "m4", role: "char", data: "W2".padEnd(40, "4") }, // protected window
            { chatId: "m5", role: "user", data: "W3".padEnd(40, "5") }, // protected window
        ];
        const e1 = anchoredEvent("e1", messages, ["m1", "m2"], { title: "E1", summary: "Buffered turn." });
        const records = storedRecords({ pages: [makeAlwaysPage()], events: [e1] });
        const previous: PlacementSnapshot = {
            prefixItems: [],
            laneOrders: {},
            prefixTokens: 0,
            prefixFlowCount: 0,
            committedAt: 1,
            compactionCount: 0,
            rebuilt: false,
            rawBufferAnchorId: "m0",
            rawBufferTokens: 0,
            rawBufferTrimCount: 0,
            rawBufferTrimmed: false,
        };

        // Variant A: sendChatAsSystem=true + automaticCachePoint=true + cloning editRequest
        // (entries stay separate, memos stripped by systemizeChat, cloned by editRequest -> traced by signature!).
        const sepBase = structuredAssembly({
            greeting: "",
            messages,
            records,
            maxContext: 1000,
            settings: {
                windowTurns: 1,
                laneTargets: { flow: 200, pages: 0, events: 0, evidence: 0, threads: 0 },
            },
            placement: { previous, policy: { rawBufferMaxTokens: 500, coalesceMaintenance: false } },
            db: { automaticCachePoint: true },
            promptSettings: { sendChatAsSystem: true, trimStartNewChat: true },
            template: [{ type: "plain", type2: "main", role: "system", text: "Rules" }, { type: "memory" }, CHAT_CARD],
            editRequest: (entries) => entries.map((entry) => ({ ...entry })),
        });
        const sepRoomy = await sepBase.run();
        const sepHeadroom = 1000 - 10 - sepRoomy.report.input;

        const sepTight = structuredAssembly({
            greeting: "",
            messages,
            records,
            maxContext: 1000,
            settings: {
                windowTurns: 1,
                laneTargets: { flow: 200, pages: 0, events: 0, evidence: 0, threads: 0 },
            },
            placement: { previous, policy: { rawBufferMaxTokens: 500, coalesceMaintenance: false } },
            db: { automaticCachePoint: true },
            promptSettings: { sendChatAsSystem: true, trimStartNewChat: true },
            template: [{ type: "plain", type2: "main", role: "system", text: "Rules" }, { type: "memory" }, CHAT_CARD],
            editRequest: (entries) => entries.map((entry) => ({ ...entry })),
        });
        // Exceed by 30 -> clears buffered m1 (NOT older uncovered m0!), leaves gapTokens === 0, coverage === "covered"!
        sepTight.host.toolSchemaTokens = async () => sepHeadroom + 30;
        const sepResult = await sepTight.run();
        const sepJoined = sepResult.texts.join("\n");
        expect(sepJoined).toContain("U0000");
        expect(sepJoined).not.toContain("B1111");
        expect(sepJoined).toContain("B2222");
        expect(sepResult.report.memory?.gapTokens).toBe(0);
        expect(sepResult.report.memory?.coverage).toBe("covered");
        // Contiguous kept suffix stops at cleared m1 -> anchor is m2, surviving buffered tokens = 43 (m2 only).
        expect(sepResult.memoryPlacement?.rawBufferAnchorId).toBe("m2");
        expect(sepResult.memoryPlacement?.rawBufferTokens).toBe(43);

        // Variant B: sendChatAsSystem=true + automaticCachePoint=false (pushPrompts merges consecutive system history
        // entries m0 + m1 + m2 into ONE removable entry — must NOT be treated as buffered-only, and if cleared by
        // recheck, ONLY uncovered m0's tokens count toward gapTokens while buffered m1 & m2 add 0!).
        const mergedRoomy = await structuredAssembly({
            greeting: "",
            messages: [
                { chatId: "m0", role: "user", data: "U0".padEnd(40, "0") }, // uncovered
                { chatId: "m1", role: "user", data: "B1".padEnd(40, "1") }, // buffered
                { chatId: "m2", role: "char", data: "B2".padEnd(40, "2") }, // buffered
                { chatId: "m3", role: "user", data: "W1".padEnd(40, "3") }, // protected -> merges? wait: protected stops removable!
                { chatId: "m4", role: "char", data: "W2".padEnd(40, "4") },
                { chatId: "m5", role: "user", data: "W3".padEnd(40, "5") },
            ],
            records,
            maxContext: 1000,
            settings: {
                windowTurns: 1,
                laneTargets: { flow: 200, pages: 0, events: 0, evidence: 0, threads: 0 },
            },
            placement: { previous, policy: { rawBufferMaxTokens: 500, coalesceMaintenance: false } },
            db: { automaticCachePoint: false },
            promptSettings: { sendChatAsSystem: true, trimStartNewChat: true },
            // Split chat ranges so [0..3] (m0, m1, m2) merge into one removable system entry and [3..end] stay separate protected!
            template: [
                { type: "plain", type2: "main", role: "system", text: "Rules" },
                { type: "memory" },
                { type: "chat", rangeStart: 0, rangeEnd: 3 },
                { type: "plain", type2: "globalNote", role: "system", text: "Divider" },
                { type: "chat", rangeStart: 3, rangeEnd: "end" },
            ],
        }).run();
        const mergedHeadroom = 1000 - 10 - mergedRoomy.report.input;

        const mergedTight = structuredAssembly({
            greeting: "",
            messages,
            records,
            maxContext: 1000,
            settings: {
                windowTurns: 1,
                laneTargets: { flow: 200, pages: 0, events: 0, evidence: 0, threads: 0 },
            },
            placement: { previous, policy: { rawBufferMaxTokens: 500, coalesceMaintenance: false } },
            db: { automaticCachePoint: false },
            promptSettings: { sendChatAsSystem: true, trimStartNewChat: true },
            template: [
                { type: "plain", type2: "main", role: "system", text: "Rules" },
                { type: "memory" },
                { type: "chat", rangeStart: 0, rangeEnd: 3 },
                { type: "plain", type2: "globalNote", role: "system", text: "Divider" },
                { type: "chat", rangeStart: 3, rangeEnd: "end" },
            ],
        });
        mergedTight.host.toolSchemaTokens = async () => mergedHeadroom + 20;
        const mergedResult = await mergedTight.run();
        expect(mergedResult.texts.join("\n")).not.toContain("U0000");
        expect(mergedResult.texts.join("\n")).not.toContain("B1111");
        // Only uncovered m0's 43 tokens count toward gapTokens; merged buffered m1 & m2 do NOT inflate gapTokens!
        expect(mergedResult.report.memory?.gapTokens).toBe(43);
        expect(mergedResult.report.memory?.coverage).toBe("gap");
        expect(mergedResult.memoryPlacement?.rawBufferAnchorId).toBe("m3");
        expect(mergedResult.memoryPlacement?.rawBufferTokens).toBe(0);
    });

    it("reports gap coverage when final token recheck clears a non-blank buffered covered entry while the memory card is empty", async () => {
        const messages: Entry[] = [
            { chatId: "m1", role: "user", data: "A remembered promise".padEnd(40, ".") }, // 43 tokens, covered & buffered
            { chatId: "m2", role: "char", data: "Old reply".padEnd(40, ".") }, // 43 tokens, uncovered
            { chatId: "m3", role: "user", data: "Recent user".padEnd(40, ".") }, // window
            { chatId: "m4", role: "char", data: "Recent reply".padEnd(40, ".") }, // window
            { chatId: "m5", role: "user", data: "Now".padEnd(40, ".") }, // window
        ];
        const e1 = anchoredEvent("e1", messages, ["m1"], { title: "Promise", summary: "Made a promise." });
        const records = storedRecords({ events: [e1] });
        const previous: PlacementSnapshot = {
            prefixItems: [],
            laneOrders: {},
            prefixTokens: 0,
            prefixFlowCount: 0,
            committedAt: 1,
            compactionCount: 0,
            rebuilt: false,
            rawBufferAnchorId: "m1",
            rawBufferTokens: 0,
            rawBufferTrimCount: 0,
            rawBufferTrimmed: false,
        };
        const baseOptions = {
            greeting: "",
            messages,
            records,
            maxContext: 600,
            settings: {
                windowTurns: 1,
                flowEvents: 0,
                laneTargets: { flow: 0, pages: 0, events: 0, evidence: 0, threads: 0 },
            },
            placement: { previous, policy: { rawBufferMaxTokens: 500, coalesceMaintenance: false } },
            template: [
                { type: "plain" as const, type2: "main" as const, role: "system" as const, text: "Rules" },
                { type: "memory" as const },
                CHAT_CARD,
            ],
        };

        const roomy = await structuredAssembly(baseOptions).run();
        expect(rawMemos(roomy.formated)).toEqual(["m1", "m2", "m3", "m4", "m5"]);
        expect(roomy.report.memory?.items).toEqual([]);
        expect(roomy.report.memory?.coverage).toBe("covered");
        const headroom = 600 - 10 - roomy.report.input;

        // Final recheck clears buffered covered m1 while the memory card is completely empty:
        // non-blank covered history left the prompt with no card standing in for it -> coverage must be "gap"!
        const tight = structuredAssembly(baseOptions);
        tight.host.toolSchemaTokens = async () => headroom + 20;
        const result = await tight.run();
        expect(rawMemos(result.formated)).toEqual(["m2", "m3", "m4", "m5"]);
        expect(result.report.memory?.items).toEqual([]);
        expect(result.report.memory?.gapTokens).toBe(0);
        expect(result.report.memory?.coverage).toBe("gap");
    });

    it("delivers required always pages once on a recent-only chat template without memory card, even with placement disabled", async () => {
        const charter = makeAlwaysPage("charter", "Charter", "Never break the oath");
        const scene = makeScene("At the gate", "Lanterns lit");
        const recentOnlyTemplate = [{ type: "chat" as const, rangeStart: -3, rangeEnd: "end" as const }];

        for (const enabled of [true, false]) {
            const { formated, texts, report, memoryPlacement } = await structuredAssembly({
                greeting: "",
                messages: fiveMessages,
                records: storedRecords({ pages: [scene, charter] }),
                template: recentOnlyTemplate,
                placement: { policy: { enabled } },
            }).run();

            // Recent raw range (-3..end) is preserved: only the last 3 raw messages appear.
            expect(rawMemos(formated)).toEqual(["m3", "m4", "m5"]);
            // The always page text appears exactly once and is verified in the manifest.
            const combined = texts.join("\n");
            expect(combined.split("Never break the oath")).toHaveLength(2);
            const charterItem = report.memory?.items?.find((item) => item.id === "charter");
            expect(charterItem?.verified).toBe(true);
            if (enabled) {
                expect(memoryPlacement?.prefixItems.some((item) => item.id === "charter")).toBe(true);
                // Raw buffer anchor must reflect the surviving raw range (m3), not the clipped m1.
                expect(memoryPlacement?.rawBufferAnchorId).toBe("m3");
            }
        }
    });

    it("respects explicit memory card position/role and strips dropped items from committed placement state after hooks", async () => {
        const charter = makeAlwaysPage("charter", "Charter", "Never break the oath");
        const scene = makeScene("At the gate", "Lanterns lit");

        // 1. Explicit memory card with custom role & position is respected (not duplicated).
        const explicit = await structuredAssembly({
            greeting: "",
            messages: fiveMessages,
            records: storedRecords({ pages: [scene, charter] }),
            template: [
                { type: "chat" as const, rangeStart: -3, rangeEnd: "end" as const },
                { type: "memory" as const, role2: "user" as const },
            ],
        }).run();
        expect(rawMemos(explicit.formated)).toEqual(["m3", "m4", "m5"]);
        const memoryEntriesWithCharter = explicit.formated.filter((entry) =>
            entry.content.includes("Never break the oath"),
        );
        expect(memoryEntriesWithCharter).toHaveLength(1);
        expect(memoryEntriesWithCharter[0].role).toBe("user");
        // Placed after the chat slice (index >= 3).
        expect(explicit.formated.indexOf(memoryEntriesWithCharter[0])).toBeGreaterThanOrEqual(3);

        // 2. When editRequest intentionally removes the prefix memory entry, both verified and placement reflect removal.
        const hooked = structuredAssembly({
            greeting: "",
            messages: fiveMessages,
            records: storedRecords({ pages: [scene, charter] }),
            template: [{ type: "chat" as const, rangeStart: -3, rangeEnd: "end" as const }],
        });
        hooked.host.runEditRequest = async (entries) =>
            entries.filter((entry) => !entry.content.includes("Never break the oath"));
        const hookedResult = await hooked.run();
        expect(hookedResult.texts.join("\n")).not.toContain("Never break the oath");
        const charterItem = hookedResult.report.memory?.items?.find((item) => item.id === "charter");
        expect(charterItem?.verified).toBe(false);
        expect(hookedResult.memoryPlacement?.prefixItems.some((item) => item.id === "charter")).toBe(false);
        expect(hookedResult.memoryPlacement?.prefixTokens).toBe(0);
    });

    it("abandons prefix reuse when an editRequest hook rewrites prefix text so exact hashes cannot be verified", async () => {
        const charter = makeAlwaysPage("charter", "Charter", "Never break the oath");
        const hooked = structuredAssembly({
            greeting: "",
            messages: fiveMessages,
            records: storedRecords({ pages: [charter] }),
            template: [{ type: "memory" as const }, CHAT_CARD],
        });
        hooked.host.runEditRequest = async (entries) =>
            entries.map((entry) =>
                entry.content.includes("Never break the oath")
                    ? { ...entry, content: entry.content + "\n[hook-injected-note]" }
                    : entry,
            );
        const result = await hooked.run();
        expect(result.texts.join("\n")).toContain("[hook-injected-note]");
        // Cannot trust pre-hook hashes after prefix text mutation: prefixItems must be cleared so next turn rebuilds safely.
        expect(result.memoryPlacement?.prefixItems).toEqual([]);
        expect(result.memoryPlacement?.prefixTokens).toBe(0);
    });

    it("reports partial verification, accurate memoryBlock, narrowed slots, and pruned placement when a hook drops only prefix fragments of a split character", async () => {
        const [rawAda] = memoryRecords(["ada"], "Archivist of the North").pages;
        const ada: MemoryPage = {
            ...rawAda,
            type: "character",
            title: "Ada",
            contextMode: "always",
            sections: [
                { ...rawAda.sections[0], heading: "identity", body: "Archivist of the North" },
                { ...rawAda.sections[0], heading: "currentState", body: "Holding a brass lantern" },
            ],
            entries: [],
        };
        const hooked = structuredAssembly({
            greeting: "",
            messages: fiveMessages,
            records: storedRecords({ pages: [ada] }),
            template: [{ type: "memory" as const }, CHAT_CARD],
        });
        // Drop only the prefix entry containing Ada's longTerm identity while keeping volatile currentState intact.
        hooked.host.runEditRequest = async (entries) =>
            entries.filter((entry) => !entry.content.includes("Archivist of the North"));

        const result = await hooked.run();
        const adaItem = result.report.memory?.items?.find((item) => item.id === "ada");
        expect(adaItem?.verified).toBe(false);
        expect(adaItem?.slots?.included).toEqual(["currentState"]);
        expect(result.report.memory?.stages?.some((s) => s.stage === "card" && s.reason === "partial")).toBe(true);
        // memoryBlock must point only to the surviving volatile entry holding currentState.
        const volatileIdx = result.formated.findIndex((entry) => entry.content.includes("Holding a brass lantern"));
        expect(volatileIdx).toBeGreaterThanOrEqual(0);
        expect(result.memoryBlock).toEqual([volatileIdx]);
        // Placement must drop the unsent longTerm fragment so the next send does not reuse a missing prefix.
        expect(result.memoryPlacement?.prefixItems).toEqual([]);
        expect(result.memoryPlacement?.prefixTokens).toBe(0);
    });

    it("keeps longTerm block and its Claude cache_control breakpoint byte-identical when midTerm changes, across automatic, manual cache, sendChatAsSystem, and tool replay", async () => {
        const adaV1 = makeSplitCharacter("ada", "Ada", "always");
        const adaV2: MemoryPage = {
            ...adaV1,
            entries: adaV1.entries!.map((entry) =>
                entry.slot === "inventory" ? { ...entry, text: "Cracked silver compass (updated)" } : entry,
            ),
        };
        const buildTurn = async (
            ada: MemoryPage,
            previous: PlacementSnapshot | undefined,
            opts: {
                template?: Options["template"];
                sendChatAsSystem?: boolean;
                automaticCachePoint?: boolean;
            } = {},
        ) =>
            structuredAssembly({
                greeting: "",
                messages: fiveMessages,
                records: storedRecords({ pages: [ada], stage: ["ada"] }),
                settings: { laneTargets: { flow: 0, pages: 0, events: 0, evidence: 0, threads: 0 } },
                placement: { previous },
                db: {
                    automaticCachePoint: opts.automaticCachePoint ?? true,
                    aiModel: "claude-sonnet-4-5-20250929",
                },
                promptSettings: opts.sendChatAsSystem ? { sendChatAsSystem: true, trimStartNewChat: true } : undefined,
                template: opts.template ?? [
                    { type: "plain", type2: "main", role: "system", text: "Stable rules" },
                    { type: "memory" },
                    CHAT_CARD,
                ],
            }).run();

        // 1. Automatic cache points: Turn 1 -> Turn 2 with inventory (midTerm) mutation.
        const t1 = await buildTurn(adaV1, undefined);
        const t2 = await buildTurn(adaV2, t1.memoryPlacement);

        expect(t2.memoryPlacement?.rebuilt).toBe(false);
        expect(t2.memoryPlacement?.longTermRebuilt).toBe(false);
        expect(t2.memoryPlacement?.midTermRebuilt).toBe(false);
        expect(t2.memoryPlacement?.rebuildScope).toBe("none");
        expect(t2.memoryPlacement?.rebuildReason).toBe("none");
        // [0] static, [1] longTerm (marked!), [2..5] m1..m4, [6] midTerm (at dynamic!), [7] volatile, [8] m5
        expect(t2.texts[1]).toBe(t1.texts[1]);
        expect(t2.texts[6]).toContain("Cracked silver compass (updated)");
        expect(t2.texts[6]).not.toContain("Unlocks the floodgate control room");
        expect(markedIndexes(t1.formated)).toEqual([0, 1, 4, 5]);
        expect(markedIndexes(t2.formated)).toEqual([0, 1, 4, 5]);
        expect(t2.formated.slice(0, 6)).toEqual(t1.formated.slice(0, 6));

        // Verify through the real Claude adapter + limitCacheControls that system[0..1] AND history breakpoints match byte-for-byte.
        const llmRecords = makeRecords({
            preset: { aiModel: "claude-sonnet-4-5-20250929" },
            secrets: { claudeAPIKey: SECRETS.claudeAPIKey },
        });
        const { registry, calls } = requestHarness(llmRecords, () => json({ content: [{ type: "text", text: "ok" }] }));
        try {
            await runRequest(registry, requestBody({ formated: t1.formated.map((e) => ({ ...e })) }));
            await runRequest(registry, requestBody({ formated: t2.formated.map((e) => ({ ...e })) }));
            expect(calls).toHaveLength(2);
            const sent1 = JSON.parse(calls[0].body);
            const sent2 = JSON.parse(calls[1].body);
            expect(getClaudeCacheControls(sent1).length).toBeLessThanOrEqual(4);
            expect(getClaudeCacheControls(sent2).length).toBeLessThanOrEqual(4);
            expect(sent1.system).toHaveLength(2);
            expect(sent2.system).toHaveLength(2);
            // static + longTerm (indices 0 and 1) AND pre-dynamic history messages are byte-identical!
            expect(sent2.system).toEqual(sent1.system);
            expect(sent2.system[1].cache_control).toEqual({ type: "ephemeral" });
            expect(sent2.messages.slice(0, 4)).toEqual(sent1.messages.slice(0, 4));
            expect(JSON.stringify(sent2.messages)).toContain("Cracked silver compass (updated)");
        } finally {
            await registry.dispose();
        }

        // 2. Manual cache card + sendChatAsSystem: automatic cache points stay off (zero collision, <= 4 breakpoints).
        const manual = await buildTurn(adaV2, t1.memoryPlacement, {
            sendChatAsSystem: true,
            automaticCachePoint: true,
            template: [
                { type: "plain", type2: "main", role: "system", text: "Stable rules" },
                { type: "memory" },
                { type: "cache", name: "manual", depth: 1, role: "all" },
                CHAT_CARD,
            ],
        });
        const manualWire = toClaudeWireBody(manual.formated, "claude-sonnet-4-5-20250929");
        limitCacheControls(manualWire);
        expect(getClaudeCacheControls(manualWire).length).toBeLessThanOrEqual(4);
        // Only the manual cache marker is set (depth 1 right after memory).
        expect(markedIndexes(manual.formated)).toHaveLength(1);
    });

    it("preserves longTerm -> midTerm -> history order and Claude cache boundary when a chat range template slices off longTerm, midTerm, or both without a memory card", async () => {
        const makeArchivist = (keyValue: string): MemoryPage => {
            const [base] = memoryRecords(["archivist"], "placeholder").pages;
            return {
                ...base,
                type: "character",
                title: "Archivist",
                contextMode: "always",
                sections: [{ ...base.sections[0], heading: "identity", body: "Archivist" + " area".repeat(1100) }],
                relationships: [],
                entries: [
                    {
                        id: "inv-key",
                        slot: "inventory",
                        label: "Key",
                        text: keyValue,
                        pinned: false,
                        updatedAt: 1,
                        provenance: [],
                        sources: [],
                        locked: false,
                    },
                ],
            };
        };

        const runTemplate = async (template: Options["template"], keyValue: string, previous?: PlacementSnapshot) =>
            structuredAssembly({
                greeting: "",
                messages: fiveMessages,
                maxContext: 16_000,
                records: storedRecords({ pages: [makeArchivist(keyValue)], stage: ["archivist"] }),
                settings: {
                    requiredCap: 8000,
                    laneTargets: { flow: 0, pages: 0, events: 0, evidence: 0, threads: 0 },
                },
                placement: { previous },
                db: {
                    automaticCachePoint: true,
                    aiModel: "claude-sonnet-4-5-20250929",
                },
                template,
            }).run();

        const blockOrderOf = (entries: { content: string }[]) =>
            entries.map((entry) => {
                if (entry.content.includes("Archivist area")) return "longTerm";
                if (entry.content.includes("inventory:")) return "midTerm";
                if (entry.content.includes("Current point:")) return "volatile";
                return "history";
            });

        // 1. Template slicing off only longTerm (rangeStart: 1) vs full range (rangeStart: 0),
        //    slicing off only midTerm ([0..1] + [2..end]), and slicing off both (rangeStart: -3).
        const cases: { name: string; template: Options["template"] }[] = [
            { name: "rangeStart:0", template: [{ type: "chat", rangeStart: 0, rangeEnd: "end" }] },
            { name: "rangeStart:1 (longTerm sliced)", template: [{ type: "chat", rangeStart: 1, rangeEnd: "end" }] },
            {
                name: "midTerm sliced",
                template: [
                    { type: "chat", rangeStart: 0, rangeEnd: 1 },
                    { type: "chat", rangeStart: 2, rangeEnd: "end" },
                ],
            },
            { name: "rangeStart:-3 (both sliced)", template: [{ type: "chat", rangeStart: -3, rangeEnd: "end" }] },
        ];

        for (const { name, template } of cases) {
            const turn1 = await runTemplate(template, "Brass key v1");
            const order1 = blockOrderOf(turn1.formated);
            const longIdx = order1.indexOf("longTerm");
            const midIdx = order1.indexOf("midTerm");
            const firstHistIdx = order1.indexOf("history");
            const lastHistIdx = order1.lastIndexOf("history");
            expect(
                order1.filter((b) => b === "longTerm"),
                `${name} longTerm once`,
            ).toHaveLength(1);
            expect(
                order1.filter((b) => b === "midTerm"),
                `${name} midTerm once`,
            ).toHaveLength(1);
            expect(longIdx, `${name} longTerm before history`).toBeLessThan(firstHistIdx);
            expect(longIdx, `${name} longTerm before midTerm`).toBeLessThan(midIdx);
            expect(turn1.formated[longIdx].cachePoint, `${name} longTerm marked`).toBe(true);
            expect(turn1.formated[midIdx].cachePoint, `${name} midTerm unmarked`).toBeUndefined();

            // Mutate only midTerm on turn 2 and verify the entire pre-dynamic prefix (longTerm + pre-dynamic history) is byte-identical.
            const turn2 = await runTemplate(template, "Silver key v2", turn1.memoryPlacement);
            expect(blockOrderOf(turn2.formated), `${name} turn2 order`).toEqual(order1);
            expect(turn2.memoryPlacement?.longTermRebuilt, `${name} longTermRebuilt`).toBe(false);
            expect(turn2.memoryPlacement?.midTermRebuilt, `${name} midTermRebuilt`).toBe(false);
            expect(turn2.formated.slice(0, midIdx), `${name} pre-dynamic prefix identical`).toEqual(
                turn1.formated.slice(0, midIdx),
            );

            const wire1 = toClaudeWireBody(turn1.formated, "claude-sonnet-4-5-20250929");
            const wire2 = toClaudeWireBody(turn2.formated, "claude-sonnet-4-5-20250929");
            limitCacheControls(wire1);
            limitCacheControls(wire2);
            expect(getClaudeCacheControls(wire1).length).toBeLessThanOrEqual(4);
            expect(getClaudeCacheControls(wire2).length).toBeLessThanOrEqual(4);
            const sys1 = wire1.system ?? [];
            const sys2 = wire2.system ?? [];
            expect(sys1).toHaveLength(1);
            expect(sys2).toHaveLength(1);
            expect(sys2[0], `${name} Claude system[0] byte-identical`).toEqual(sys1[0]);
            expect(sys2[0].cache_control, `${name} Claude longTerm breakpoint`).toEqual({
                type: "ephemeral",
            });
            expect(JSON.stringify(wire2.messages), `${name} Claude midTerm updated`).toContain("Silver key v2");
        }
    });

    const chatRange = (rangeStart: number, rangeEnd: number | "end") => ({
        type: "chat" as const,
        rangeStart,
        rangeEnd,
    });
    const plainCard = (text: string) => ({
        type: "plain" as const,
        type2: "main" as const,
        role: "system" as const,
        text,
    });
    const runRanges = (
        template: NonNullable<Options["template"]>,
        sendChatAsSystem = false,
        ada = makeSplitCharacter(),
    ) =>
        structuredAssembly({
            greeting: "",
            messages: fiveMessages,
            records: storedRecords({ pages: [ada], stage: ["ada"] }),
            db: { automaticCachePoint: !sendChatAsSystem, aiModel: "claude-sonnet-4-5-20250929" },
            promptSettings: { sendChatAsSystem, trimStartNewChat: true },
            template,
        }).run();

    it.each([
        { name: "late long-term range", first: chatRange(1, "end"), second: chatRange(0, 1) },
        { name: "late history slice", first: chatRange(2, "end"), second: chatRange(1, 2) },
        { name: "overlapping long-term range", first: chatRange(0, 1), second: CHAT_CARD },
        { name: "overlapping history range", first: chatRange(0, 2), second: chatRange(1, "end") },
        {
            name: "overlapping systemized history",
            first: chatRange(0, 4),
            second: CHAT_CARD,
            sendChatAsSystem: true,
        },
    ])(
        "sends implicit long-term prefix once before history and mid-term once at dynamic for $name",
        async ({ first, second, sendChatAsSystem }) => {
            const { formated, texts } = await runRanges(
                [plainCard("Stable rules"), first, plainCard("Between ranges"), second],
                sendChatAsSystem,
            );
            const text = texts.join("\n");
            const longTerm = "Harbor archivist";
            const midTerm = "Unlocks the floodgate control room";
            expect(text.split(longTerm)).toHaveLength(2);
            expect(text.split(midTerm)).toHaveLength(2);
            expect(text.indexOf("Stable rules")).toBeLessThan(text.indexOf(longTerm));
            const firstPresentHistory = fiveMessages.find((m) => text.includes(m.data))!.data;
            expect(text.indexOf(longTerm)).toBeLessThan(text.indexOf(firstPresentHistory));
            expect(text.indexOf(longTerm)).toBeLessThan(text.indexOf(midTerm));
            const markerTexts = formated
                .filter((entry) => entry.cachePoint)
                .map((entry) => entry.content)
                .join("\n");
            if (sendChatAsSystem) {
                expect(markerTexts).toBe("");
            } else {
                expect(markerTexts).toContain("Stable rules");
                expect(markerTexts).toContain(longTerm);
                expect(markerTexts).not.toContain(midTerm);
            }
        },
    );

    it("delivers RULE_HEADER once on mid-term memory at dynamic without marking mid-term as prefix when no long-term items exist", async () => {
        const ada = makeSplitCharacter();
        const inventoryOnly = {
            ...ada,
            sections: [],
            entries: ada.entries!.filter((entry) => entry.slot === "inventory"),
        };
        const { texts, formated } = await runRanges([chatRange(1, 2), CHAT_CARD], false, inventoryOnly);
        const text = texts.join("\n");
        const inventory = "Unlocks the floodgate control room";
        expect(text.split(RULE_HEADER)).toHaveLength(2);
        expect(text.split(inventory)).toHaveLength(2);
        expect(text.indexOf(RULE_HEADER)).toBeLessThan(text.indexOf(inventory));
        expect(text.indexOf(fiveMessages[0].data)).toBeLessThan(text.indexOf(inventory));
        expect(formated.find((entry) => entry.content.includes(inventory))?.cachePoint).toBeUndefined();
    });

    it("preserves a manual cache point on implicit long-term prefix and places mid-term at dynamic", async () => {
        const { formated, texts } = await runRanges([
            plainCard("Stable rules"),
            chatRange(0, 1),
            { type: "cache", name: "longTerm", depth: 1, role: "all" },
            plainCard("Between ranges"),
            chatRange(1, "end"),
            { type: "dynamic" },
        ]);
        expect(texts.slice(0, 4)).toEqual([
            "Stable rules",
            expect.stringContaining("Harbor archivist"),
            "Between ranges",
            fiveMessages[0].data,
        ]);
        expect(texts.at(-2)).toContain("Unlocks the floodgate control room");
        expect(texts.at(-1)).toContain("Inspecting the sluice gate");
        expect(markedIndexes(formated)).toEqual([1]);
    });

    it("sends implicit long-term prefix and dynamic mid-term when no chat range selects history", async () => {
        const { texts } = await runRanges([plainCard("Stable rules"), chatRange(0, 1), plainCard("After ranges")]);
        const text = texts.join("\n");
        expect(text.split("Harbor archivist")).toHaveLength(2);
        expect(text.split("Unlocks the floodgate control room")).toHaveLength(2);
        expect(text.indexOf("Harbor archivist")).toBeLessThan(text.indexOf("Unlocks the floodgate control room"));
        expect(text).not.toContain(fiveMessages[0].data);
    });

    const history = fiveMessages.map(({ data }) => data);
    it.each([
        {
            name: "in front of the history",
            template: [plainCard("Stable rules"), { type: "dynamic" as const }, CHAT_CARD],
            rest: history,
        },
        {
            name: "between two chat cards",
            template: [plainCard("Stable rules"), chatRange(0, -1), { type: "dynamic" as const }, chatRange(-1, "end")],
            rest: history,
            before: 4,
        },
        {
            name: "behind a chat card that selects nothing",
            template: [plainCard("Stable rules"), chatRange(0, 0), { type: "dynamic" as const }],
            rest: [],
        },
    ])(
        "sends mid-term and volatile memory at a dynamic card $name, behind the implicit long-term prefix",
        async (row) => {
            const { texts, formated } = await runRanges(row.template);
            const before = row.before ?? 0;
            expect(texts).toEqual([
                "Stable rules",
                expect.stringContaining("Harbor archivist"),
                ...row.rest.slice(0, before),
                expect.stringContaining("Unlocks the floodgate control room"),
                expect.stringContaining("Inspecting the sluice gate"),
                ...row.rest.slice(before),
            ]);
            // No automatic marker covers mid-term, volatile, or anything behind the dynamic card.
            expect(markedIndexes(formated).filter((index) => index >= 2 + before)).toEqual([]);
            expect(markedIndexes(formated).slice(0, 2)).toEqual([0, 1]);
        },
    );

    it("preserves combined Structured Memory once without a dynamic or memory card across sliced and overlapping chat ranges", async () => {
        const records = storedRecords({
            pages: [makeSplitCharacter()],
            stage: ["ada"],
        });
        const sliced = await structuredAssembly({
            greeting: "",
            messages: fiveMessages,
            records,
            useDynamicSlot: false,
            template: [plainCard("Stable rules"), chatRange(-1, "end")],
            db: { automaticCachePoint: true, aiModel: "claude-sonnet-4-5-20250929" },
        }).run();
        const slicedJoined = sliced.texts.join("\n");
        expect(slicedJoined).toContain("Harbor archivist");
        expect(slicedJoined).toContain("Inspecting the sluice gate");
        expect(slicedJoined.split("Harbor archivist")).toHaveLength(2);
        // Combined card without dynamic slot is NOT marked as a cacheable prefix entry.
        const memoryIndex = sliced.formated.findIndex((entry) => entry.content.includes("Harbor archivist"));
        expect(memoryIndex).toBe(1);
        expect(sliced.formated[memoryIndex].cachePoint).toBeUndefined();

        const overlapping = await structuredAssembly({
            greeting: "",
            messages: fiveMessages,
            records,
            useDynamicSlot: false,
            template: [plainCard("Stable rules"), CHAT_CARD, CHAT_CARD],
            db: { automaticCachePoint: true, aiModel: "claude-sonnet-4-5-20250929" },
        }).run();
        const overlapJoined = overlapping.texts.join("\n");
        expect(overlapJoined.split("Harbor archivist")).toHaveLength(2);
    });
});

const USER_LONG_TERM_INNER_FORMAT = `# Pre-previous Context, Summaries of earlier(pre-previous) plotlines retrieved based on their relevance to the current context.
(Guideline: This serves as long-term memory. Use it to ensure continuity in plot progression and character recollection without re-summarizing this content. By default, assume the flow of time follows the chapter(if specified) order unless indicated otherwise. Also, characters should not mention specific dates when recalling the past, unless the day holds special significance.)

{{slot}}`;

describe("memory-centric preset with custom innerFormat, lorebook snapshot, and mid-term updates", () => {
    it("renders custom memory innerFormat once and keeps long-term memory and lorebook snapshot byte-identical across condition and inventory changes", async () => {
        const FIXED_NOW = 1_700_000_000_000;
        const loreEntries: loreBook[] = [
            {
                key: "world",
                secondkey: "",
                comment: "World rule",
                mode: "normal",
                alwaysActive: true,
                selective: false,
                insertorder: 10,
                content: "The harbor bell tolls at dusk and seals the outer sluice.",
            },
        ];

        const makeCharacter = (inventoryText: string, conditionText: string): MemoryPage => {
            const [base] = memoryRecords(["ada"], "placeholder").pages;
            return {
                ...base,
                type: "character",
                title: "Ada",
                contextMode: "always",
                sections: [{ ...base.sections[0], heading: "identity", body: "Harbor archivist" }],
                relationships: [],
                entries: [
                    {
                        id: "ada-inv",
                        slot: "inventory",
                        label: "Brass Key",
                        text: inventoryText,
                        pinned: true,
                        updatedAt: 1,
                        provenance: [],
                        sources: [],
                        locked: false,
                    },
                    {
                        id: "ada-cond",
                        slot: "condition",
                        label: "Fatigue",
                        text: conditionText,
                        pinned: true,
                        updatedAt: 1,
                        provenance: [],
                        sources: [],
                        locked: false,
                    },
                ],
            };
        };

        let currentAda = makeCharacter("Unlocks the floodgate control room", "Drenched from rain");
        const records = storedRecords({ pages: [currentAda], stage: ["ada"] });
        const assembly = structuredAssembly({
            greeting: "",
            messages: fiveMessages,
            records,
            settings: { laneTargets: { flow: 0, pages: 0, events: 0, evidence: 0, threads: 0 } },
            db: {
                automaticCachePoint: true,
                aiModel: "claude-sonnet-4-5-20250929",
            },
            promptSettings: { loreCacheMode: "snapshot" },
            template: [
                { type: "plain", type2: "main", role: "system", text: "System instructions" },
                { type: "memory", innerFormat: USER_LONG_TERM_INNER_FORMAT },
                { type: "lorebook" },
                { type: "dynamic" },
                { type: "chat", rangeStart: -3, rangeEnd: "end" },
            ],
        });
        assembly.host.activateLore = (settings) =>
            activateLore(
                {
                    character: { name: assembly.host.owner.name, globalLore: loreEntries },
                    chat: assembly.chat,
                    moduleLorebooks: [],
                    loreBookDepth: 2,
                    loreBookToken: 1000,
                    userName: "User",
                    ...settings,
                },
                {
                    findCharacterName: (id) => assembly.host.findCharacter(id).name,
                    parseCBS: assembly.host.parse,
                    tokenize: assembly.host.memory.tokenize,
                    getChatVar: () => "null",
                    setChatVar: () => {},
                    pickHashRand: (seed, text) => seed + text.length,
                    testRegex: (pattern, flags, text) => new RegExp(pattern, flags).test(text),
                },
            );

        let previousMemory: PlacementSnapshot | undefined;
        let previousLore: LoreSnapshot | undefined;

        const sendTurn = async (inventoryText: string, conditionText: string) => {
            currentAda = makeCharacter(inventoryText, conditionText);
            records.pages = [currentAda];
            const baseStructured = assembly.host.memoryJob.structuredMemory!;
            assembly.host.memoryJob.structuredMemory = {
                ...baseStructured,
                placement: {
                    previous: previousMemory,
                    now: FIXED_NOW,
                },
            };
            assembly.host.lorePlacement = {
                previous: previousLore,
                now: FIXED_NOW,
                ttlMs: 300_000,
            };
            const out = await assembly.run();
            if (out.memoryPlacement) {
                previousMemory = { ...out.memoryPlacement, committedAt: FIXED_NOW };
            }
            if (out.lorePlacement) {
                previousLore = { ...out.lorePlacement, committedAt: FIXED_NOW };
            }
            return out;
        };

        const baseline = await sendTurn("Unlocks the floodgate control room", "Drenched from rain");
        const afterCondition = await sendTurn("Unlocks the floodgate control room", "Warmed by the brazier");
        const afterInventory = await sendTurn("Rusted iron lantern", "Warmed by the brazier");

        for (const turn of [baseline, afterCondition, afterInventory]) {
            const joined = turn.texts.join("\n");
            expect(joined).not.toContain("[m:");
            expect(joined.split("# Pre-previous Context")).toHaveLength(2);
            expect(joined.split("(Guideline: This serves as long-term memory.")).toHaveLength(2);
            expect(joined.split("Harbor archivist")).toHaveLength(2);
            expect(joined.split("Ongoing details:")).toHaveLength(2);
        }

        // Order in baseline: [0] system, [1] longTerm memory, [2] lorebook, [3] midTerm memory (at dynamic), [4] volatile memory (at dynamic), [5..7] m3..m5
        const loreIndex = baseline.texts.findIndex((text) => text.includes("The harbor bell tolls at dusk"));
        const midTermIndex = baseline.texts.findIndex((text) => text.includes("Ongoing details:"));
        const volatileIndex = baseline.texts.findIndex((text) => text.includes("Fatigue"));
        expect(loreIndex).toBe(2);
        expect(midTermIndex).toBe(3);
        expect(volatileIndex).toBe(4);

        // Pre-dynamic prefix ([0] system, [1] longTerm memory, [2] lorebook) stays byte-identical in role, content, and cachePoint.
        const prefixSlice = (formated: readonly OpenAIChat[]) =>
            formated.slice(0, 3).map(({ role, content, cachePoint }) => ({ role, content, cachePoint }));
        expect(prefixSlice(afterCondition.formated)).toEqual(prefixSlice(baseline.formated));
        expect(prefixSlice(afterInventory.formated)).toEqual(prefixSlice(baseline.formated));
        expect(baseline.formated[1].cachePoint).toBe(true);
        expect(baseline.formated[2].cachePoint).toBe(true);
        expect(baseline.formated[3].cachePoint).toBeUndefined();
        expect(baseline.formated[4].cachePoint).toBeUndefined();

        // Lorebook snapshot is reused without prefixChanged or memoryRebuilt across both condition and inventory edits.
        expect(baseline.report.lore.cache).toMatchObject({ mode: "snapshot", reason: "initial" });
        expect(afterCondition.report.lore.cache).not.toHaveProperty("reason");
        expect(afterInventory.report.lore.cache).not.toHaveProperty("reason");

        // Long-term memory placement is reused without rebuild across both edits, and stale midTerm/dynamic values do not leak.
        expect(baseline.report.memory?.placement).toEqual({ action: "initial", midTermIncluded: true });
        expect(afterCondition.report.memory?.placement).toEqual({ action: "reused", midTermIncluded: true });
        expect(afterInventory.report.memory?.placement).toEqual({ action: "reused", midTermIncluded: true });
        expect(afterCondition.memoryPlacement?.longTermRebuilt).toBe(false);
        expect(afterInventory.memoryPlacement?.longTermRebuilt).toBe(false);
        expect(afterInventory.texts.join("\n")).toContain("Rusted iron lantern");
        expect(afterInventory.texts.join("\n")).not.toContain("Unlocks the floodgate control room");
        expect(afterInventory.texts.join("\n")).toContain("Warmed by the brazier");
        expect(afterInventory.texts.join("\n")).not.toContain("Drenched from rain");

        // Verify through the real Claude request path + limitCacheControls that system[0..2] (including lorebook cache_control) match byte-for-byte.
        const llmRecords = makeRecords({
            preset: { aiModel: "claude-sonnet-4-5-20250929" },
            secrets: { claudeAPIKey: SECRETS.claudeAPIKey },
        });
        const { registry, calls } = requestHarness(llmRecords, () => json({ content: [{ type: "text", text: "ok" }] }));
        try {
            for (const turn of [baseline, afterCondition, afterInventory]) {
                await runRequest(registry, requestBody({ formated: turn.formated.map((e) => ({ ...e })) }));
            }
            expect(calls).toHaveLength(3);
            const [sent1, sent2, sent3] = calls.map((call) => JSON.parse(call.body));
            for (const sent of [sent1, sent2, sent3]) {
                expect(getClaudeCacheControls(sent).length).toBeLessThanOrEqual(4);
                expect(sent.system[0].cache_control).toEqual({ type: "ephemeral" });
                expect(sent.system[1].cache_control).toEqual({ type: "ephemeral" });
                expect(sent.system[2].cache_control).toEqual({ type: "ephemeral" });
                expect(sent.system[3].cache_control).toBeUndefined();
            }
            expect(sent2.system.slice(0, 3)).toEqual(sent1.system.slice(0, 3));
            expect(sent3.system.slice(0, 3)).toEqual(sent1.system.slice(0, 3));
        } finally {
            await registry.dispose();
        }
    });
});
