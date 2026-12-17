// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import type { loreBook, Message } from "../../../shared/database.ts";
import { createHypaV3Preset } from "../../../shared/hypaV3Presets.ts";
import { resolveModelInfo } from "../../../shared/llm/models.ts";
import { activateLore } from "../../../shared/lore/activation.ts";
import type { OpenAIChat } from "../../../shared/openai.ts";
import { hasDynamicSlot, insertDynamicSlotBeforeLastTurn } from "../../../shared/prompt.ts";
import type { MemoryEvent, MemoryPage } from "../../../shared/structuredMemory.ts";
import { messageSourceHash } from "../data/memoryStore.ts";
import { getClaudeCacheControls, limitCacheControls } from "../llm/claudeObserver.ts";
import type { AssemblyMemoryJob } from "../prompt/assemble.ts";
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
import { memoryRecords } from "./memoryFixtures.ts";

afterEach(() => {
    vi.restoreAllMocks();
});

const RULE_HEADER =
    "These records are authoritative for the past, and the scene for the present; recent messages win over both.";

const USER_LONG_TERM_INNER_FORMAT = `# Pre-previous Context, Summaries of earlier(pre-previous) plotlines retrieved based on their relevance to the current context.
(Guideline: This serves as long-term memory. Use it to ensure continuity in plot progression and character recollection without re-summarizing this content. By default, assume the flow of time follows the chapter(if specified) order unless indicated otherwise. Also, characters should not mention specific dates when recalling the past, unless the day holds special significance.)

{{slot}}`;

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
        "structured-midterm-placement-test",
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

describe("mid-term dynamic placement, lorebook snapshot reuse, and verified placement diagnostics", () => {
    it("keeps pre-dynamic prefix and lorebook snapshot byte-identical across relationships, goals, inventory, openContinuity, initial mid-term creation, and full mid-term deletion", async () => {
        const FIXED_NOW = 1_700_000_000_000;
        const loreEntries: loreBook[] = [
            {
                key: "harbor",
                secondkey: "",
                comment: "Always lore",
                mode: "normal",
                alwaysActive: true,
                selective: false,
                insertorder: 1,
                content: "Stone seawalls guard the north quay.",
            },
            {
                key: "bell",
                secondkey: "",
                comment: "Dynamic keyword lore",
                mode: "normal",
                alwaysActive: false,
                selective: false,
                insertorder: 2,
                content: "The watchtower bell rings twice at midnight.",
            },
        ];

        type MidState = {
            relationship?: string;
            goal?: string;
            inventory?: string;
            continuity?: string;
        };

        const makeCast = (mid: MidState): MemoryPage[] => {
            const [adaBase, benBase] = memoryRecords(["ada", "ben"], "placeholder").pages;
            const ben: MemoryPage = {
                ...benBase,
                type: "character",
                title: "Ben",
                contextMode: "always",
                sections: [{ ...benBase.sections[0], heading: "identity", body: "Dockmaster" }],
                relationships: [],
                entries: [
                    {
                        id: "ben-goal",
                        slot: "goals",
                        label: "Patrol",
                        text: "Keep the pier lanterns burning",
                        pinned: true,
                        updatedAt: 1,
                        provenance: [],
                        sources: [],
                        locked: false,
                    },
                ],
            };
            const adaEntries: NonNullable<MemoryPage["entries"]> = [];
            if (mid.goal) {
                adaEntries.push({
                    id: "ada-goal",
                    slot: "goals",
                    label: "Archive",
                    text: mid.goal,
                    pinned: true,
                    updatedAt: 1,
                    provenance: [],
                    sources: [],
                    locked: false,
                });
            }
            if (mid.inventory) {
                adaEntries.push({
                    id: "ada-inv",
                    slot: "inventory",
                    label: "Key",
                    text: mid.inventory,
                    pinned: true,
                    updatedAt: 1,
                    provenance: [],
                    sources: [],
                    locked: false,
                });
            }
            if (mid.continuity) {
                adaEntries.push({
                    id: "ada-open",
                    slot: "openContinuity",
                    label: "Promise",
                    text: mid.continuity,
                    pinned: true,
                    updatedAt: 1,
                    provenance: [],
                    sources: [],
                    locked: false,
                });
            }
            const ada: MemoryPage = {
                ...adaBase,
                type: "character",
                title: "Ada",
                contextMode: "always",
                sections: [
                    { ...adaBase.sections[0], heading: "identity", body: "Harbor archivist" },
                    { ...adaBase.sections[0], heading: "currentState", body: "Standing on the pier" },
                ],
                relationships: mid.relationship
                    ? [
                          {
                              id: "rel-ben",
                              target: { kind: "page", pageId: "ben", fallbackName: "Ben" },
                              standing: mid.relationship,
                              pinned: true,
                              updatedAt: 1,
                              provenance: [],
                              sources: [],
                              locked: false,
                          },
                      ]
                    : [],
                entries: adaEntries,
            };
            return [ada, ben];
        };

        const messages: Entry[] = [...fiveMessages.slice(0, 4), { chatId: "m5", role: "user", data: "Hear the bell" }];
        const records = storedRecords({ pages: makeCast({}), stage: ["ada", "ben"] });
        const assembly = structuredAssembly({
            greeting: "",
            messages,
            records,
            settings: { laneTargets: { flow: 0, pages: 0, events: 0, evidence: 0, threads: 0 } },
            db: { automaticCachePoint: true, aiModel: "claude-sonnet-4-5-20250929" },
            promptSettings: { loreCacheMode: "snapshot" },
            template: [
                { type: "plain", type2: "main", role: "system", text: "System rules" },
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
        const send = async (pages: MemoryPage[], userText = "Hear the bell") => {
            records.pages = pages;
            assembly.chat.message.at(-1)!.data = userText;
            const baseStructured = assembly.host.memoryJob.structuredMemory!;
            assembly.host.memoryJob.structuredMemory = {
                ...baseStructured,
                placement: { previous: previousMemory, now: FIXED_NOW },
            };
            assembly.host.lorePlacement = { previous: previousLore, now: FIXED_NOW, ttlMs: 300_000 };
            const out = await assembly.run();
            if (out.memoryPlacement) previousMemory = { ...out.memoryPlacement, committedAt: FIXED_NOW };
            if (out.lorePlacement) previousLore = { ...out.lorePlacement, committedAt: FIXED_NOW };
            return out;
        };

        const t0NoAdaMid = await send(makeCast({}), "Quiet evening");
        const prefixOf = (formated: readonly OpenAIChat[]) =>
            formated.slice(0, 3).map(({ role, content, cachePoint }) => ({ role, content, cachePoint }));
        const expectedPrefix = prefixOf(t0NoAdaMid.formated);

        const t1Created = await send(
            makeCast({
                relationship: "Trusted colleague",
                goal: "Catalog the sunken ledger",
                inventory: "Brass key",
                continuity: "Return the ledger by dawn",
            }),
            "Hear the bell",
        );
        // Dynamic section order when keyword lore activates: [3] midTerm -> [4] dynamic lore tail -> [5] dynamic memory.
        expect(t1Created.texts[3]).toContain("Ongoing details:");
        expect(t1Created.texts[3].indexOf("Ada |")).toBeLessThan(t1Created.texts[3].indexOf("Ben |"));
        expect(t1Created.texts[4]).toContain("<Active Lorebook Entries>");
        expect(t1Created.texts[4]).toContain("watchtower bell");
        expect(t1Created.texts[5]).toContain("Standing on the pier");
        expect(prefixOf(t1Created.formated)).toEqual(expectedPrefix);
        expect(t1Created.report.lore.cache).not.toHaveProperty("reason");
        // Dynamic memory token count includes midTerm + dynamic memory once each and excludes dynamic lorebook tail.
        expect(t1Created.report.memory?.dynamic).toBe(
            await countPromptTokens(assembly.host.tokenizer, [t1Created.formated[3], t1Created.formated[5]]),
        );

        const t2Rel = await send(
            makeCast({
                relationship: "Bitter rival",
                goal: "Catalog the sunken ledger",
                inventory: "Brass key",
                continuity: "Return the ledger by dawn",
            }),
        );
        expect(prefixOf(t2Rel.formated)).toEqual(expectedPrefix);
        expect(t2Rel.texts.join("\n")).toContain("Bitter rival");
        expect(t2Rel.texts.join("\n")).not.toContain("Trusted colleague");

        const t3Goal = await send(
            makeCast({
                relationship: "Bitter rival",
                goal: "Seal the floodgate",
                inventory: "Brass key",
                continuity: "Return the ledger by dawn",
            }),
        );
        expect(prefixOf(t3Goal.formated)).toEqual(expectedPrefix);
        expect(t3Goal.texts.join("\n")).toContain("Seal the floodgate");
        expect(t3Goal.texts.join("\n")).not.toContain("Catalog the sunken ledger");

        const t4Inv = await send(
            makeCast({
                relationship: "Bitter rival",
                goal: "Seal the floodgate",
                inventory: "Silver compass",
                continuity: "Return the ledger by dawn",
            }),
        );
        expect(prefixOf(t4Inv.formated)).toEqual(expectedPrefix);
        expect(t4Inv.texts.join("\n")).toContain("Silver compass");
        expect(t4Inv.texts.join("\n")).not.toContain("Brass key");

        const t5Cont = await send(
            makeCast({
                relationship: "Bitter rival",
                goal: "Seal the floodgate",
                inventory: "Silver compass",
                continuity: "Meet at the lighthouse",
            }),
        );
        expect(prefixOf(t5Cont.formated)).toEqual(expectedPrefix);
        expect(t5Cont.texts.join("\n")).toContain("Meet at the lighthouse");
        expect(t5Cont.texts.join("\n")).not.toContain("Return the ledger by dawn");

        const noMidCast = makeCast({}).map((p) => ({ ...p, entries: [], relationships: [] }));
        const t6Deleted = await send(noMidCast);
        expect(prefixOf(t6Deleted.formated)).toEqual(expectedPrefix);
        expect(t6Deleted.texts.join("\n")).not.toContain("Ongoing details:");
        expect(t6Deleted.texts.join("\n")).not.toContain("Silver compass");
        expect(t6Deleted.texts.join("\n")).not.toContain("Keep the pier lanterns burning");
        expect(t6Deleted.report.lore.cache).not.toHaveProperty("reason");
        expect(t6Deleted.report.memory?.placement).toEqual({ action: "reused", midTermIncluded: false });

        // Ada precedes Ben in stored order but contributes no long-term text. Her first or
        // last inventory item changes the number of required pages, while Ben stays unchanged.
        const inventoryOnlyCast = (inventory?: string) => {
            const [ada, ben] = makeCast(inventory ? { inventory } : {});
            return [{ ...ada, sections: [] }, ben];
        };
        for (const nextMessage of ["Hear the bell", "Quiet evening"]) {
            previousMemory = undefined;
            previousLore = undefined;
            const baseline = await send(inventoryOnlyCast(), "Hear the bell");
            expect(baseline.texts[1]).toContain("Dockmaster");
            expect(baseline.texts[2]).toContain("watchtower bell");
            const added = await send(inventoryOnlyCast("Brass key"), nextMessage);
            expect(added.texts.join("\n")).toContain("Brass key");
            const removed = await send(inventoryOnlyCast(), nextMessage);
            expect(removed.texts.join("\n")).not.toContain("Brass key");
            for (const turn of [added, removed]) {
                expect(turn.texts[1]).toBe(baseline.texts[1]);
                expect.soft(turn.report.memory?.placement?.action).toBe("reused");
                expect.soft(turn.report.lore.cache?.reason).toBeUndefined();
                expect.soft(prefixOf(turn.formated)).toEqual(prefixOf(baseline.formated));
            }
        }
    });

    it("handles mid-term-only, long-term-only, and empty memory without emitting empty custom innerFormat wrappers or false reuse diagnostics", async () => {
        const [base] = memoryRecords(["ada"], "placeholder").pages;
        const midOnlyAda: MemoryPage = {
            ...base,
            type: "character",
            title: "Ada",
            contextMode: "always",
            sections: [],
            relationships: [],
            entries: [
                {
                    id: "ada-inv",
                    slot: "inventory",
                    label: "Lantern",
                    text: "Brass storm lantern",
                    pinned: true,
                    updatedAt: 1,
                    provenance: [],
                    sources: [],
                    locked: false,
                },
            ],
        };
        const longOnlyAda: MemoryPage = {
            ...base,
            type: "character",
            title: "Ada",
            contextMode: "always",
            sections: [{ ...base.sections[0], heading: "identity", body: "Harbor archivist" }],
            relationships: [],
            entries: [],
        };

        const runWithPages = async (pages: MemoryPage[], previous?: PlacementSnapshot) =>
            structuredAssembly({
                greeting: "",
                messages: fiveMessages,
                records: storedRecords({ pages, stage: pages.map((p) => p.id) }),
                settings: { laneTargets: { flow: 0, pages: 0, events: 0, evidence: 0, threads: 0 } },
                placement: { previous, now: 1000 },
                db: { automaticCachePoint: true },
                template: [
                    { type: "plain", type2: "main", role: "system", text: "System rules" },
                    { type: "memory", innerFormat: USER_LONG_TERM_INNER_FORMAT },
                    { type: "dynamic" },
                    { type: "chat", rangeStart: -2, rangeEnd: "end" },
                ],
            }).run();

        const midTurn1 = await runWithPages([midOnlyAda]);
        const midTurn2 = await runWithPages([midOnlyAda], midTurn1.memoryPlacement);
        for (const turn of [midTurn1, midTurn2]) {
            const joined = turn.texts.join("\n");
            expect(joined).not.toContain("# Pre-previous Context");
            expect(joined.split(RULE_HEADER)).toHaveLength(2);
            expect(joined).toContain("Ongoing details:");
            expect(joined).toContain("Brass storm lantern");
            expect(turn.report.memory?.placement).toEqual({ action: "none", midTermIncluded: true });
            expect(turn.report.memory?.tokens).toBe(turn.report.memory?.dynamic);
        }

        const emptyTurn1 = await runWithPages([]);
        const emptyTurn2 = await runWithPages([], emptyTurn1.memoryPlacement);
        for (const turn of [emptyTurn1, emptyTurn2]) {
            const joined = turn.texts.join("\n");
            expect(joined).not.toContain("# Pre-previous Context");
            expect(joined).not.toContain(RULE_HEADER);
            expect(turn.report.memory?.tokens).toBe(0);
            expect(turn.report.memory?.dynamic).toBe(0);
            expect(turn.report.memory?.placement).toEqual({ action: "none", midTermIncluded: false });
        }

        const longTurn1 = await runWithPages([longOnlyAda], emptyTurn2.memoryPlacement);
        expect(longTurn1.texts.join("\n").split("# Pre-previous Context")).toHaveLength(2);
        expect(longTurn1.texts.join("\n")).not.toContain("Ongoing details:");
        expect(longTurn1.report.memory?.placement).toEqual({ action: "initial", midTermIncluded: false });

        const longTurn2 = await runWithPages([longOnlyAda], longTurn1.memoryPlacement);
        expect(longTurn2.report.memory?.placement).toEqual({ action: "reused", midTermIncluded: false });
    });

    it("records accurate placement diagnostics for staged long-term records, identity edits, estimated TTL expiry, budget pressure, and unsplit templates", async () => {
        const messages: Entry[] = [
            { chatId: "m1", role: "user", data: "First harbor watch" },
            { chatId: "m2", role: "char", data: "Lit the beacon" },
            { chatId: "m3", role: "user", data: "Second harbor watch" },
            { chatId: "m4", role: "char", data: "Closed the gate" },
            { chatId: "m5", role: "user", data: "Current watch" },
            { chatId: "m6", role: "char", data: "Standing by" },
            { chatId: "m7", role: "user", data: "Report" },
        ];
        const [base] = memoryRecords(["ada"], "placeholder").pages;
        const makeAda = (identityText: string): MemoryPage => ({
            ...base,
            type: "character",
            title: "Ada",
            contextMode: "always",
            sections: [{ ...base.sections[0], heading: "identity", body: identityText }],
            relationships: [],
            entries: [],
        });

        const e1 = anchoredEvent("e1", messages, ["m1", "m2"], { title: "Watch 1", summary: "Lit the beacon." });
        const e2 = anchoredEvent("e2", messages, ["m3", "m4"], { title: "Watch 2", summary: "Closed the gate." });

        const send = async (opts: {
            ada: MemoryPage;
            events: MemoryEvent[];
            previous?: PlacementSnapshot;
            now: number;
            maxContext?: number;
            useDynamicSlot?: boolean;
            policy?: Partial<PlacementPolicy>;
            editRequest?: Options["editRequest"];
        }) =>
            structuredAssembly({
                greeting: "",
                messages,
                maxContext: opts.maxContext ?? 10_000,
                useDynamicSlot: opts.useDynamicSlot ?? true,
                records: storedRecords({ pages: [opts.ada], events: opts.events, stage: ["ada"] }),
                settings: {
                    windowTurns: 1,
                    flowKeyLineEvents: 0,
                    laneTargets: { flow: 400, pages: 0, events: 0, evidence: 0, threads: 0 },
                },
                placement: {
                    previous: opts.previous,
                    now: opts.now,
                    policy: { prefixFlushItems: 3, estimatedCacheTtlMs: 300_000, ...opts.policy },
                },
                editRequest: opts.editRequest,
                template:
                    opts.useDynamicSlot === false
                        ? [{ type: "memory", innerFormat: USER_LONG_TERM_INNER_FORMAT }, CHAT_CARD]
                        : [
                              { type: "memory", innerFormat: USER_LONG_TERM_INNER_FORMAT },
                              { type: "dynamic" },
                              { type: "chat", rangeStart: -3, rangeEnd: "end" },
                          ],
            }).run();

        const t1 = await send({ ada: makeAda("Harbor archivist"), events: [e1], now: 1_000_000 });
        expect(t1.report.memory?.placement).toEqual({ action: "initial", midTermIncluded: false });

        const t2Staged = await send({
            ada: makeAda("Harbor archivist"),
            events: [e1, e2],
            previous: { ...t1.memoryPlacement!, committedAt: 1_000_000 },
            now: 1_010_000,
        });
        expect(t2Staged.report.memory?.placement).toEqual({
            action: "reused",
            staged: true,
            midTermIncluded: false,
        });
        const t2StagedDropped = await send({
            ada: makeAda("Harbor archivist"),
            events: [e1, e2],
            previous: { ...t1.memoryPlacement!, committedAt: 1_000_000 },
            now: 1_010_000,
            editRequest: (entries) => entries.filter((entry) => !entry.content.includes("Closed the gate.")),
        });
        expect(t2StagedDropped.report.memory?.placement).toEqual({
            action: "reused",
            midTermIncluded: false,
        });

        const t3Identity = await send({
            ada: makeAda("Royal cartographer"),
            events: [e1, e2],
            previous: { ...t2Staged.memoryPlacement!, committedAt: 1_010_000 },
            now: 1_020_000,
        });
        expect(t3Identity.texts[0]).toContain("Royal cartographer");
        expect(t3Identity.report.memory?.placement).toEqual({
            action: "rebuilt",
            reason: "longTerm_changed",
            midTermIncluded: false,
        });

        const t4Expired = await send({
            ada: makeAda("Royal cartographer"),
            events: [e1, e2],
            previous: { ...t3Identity.memoryPlacement!, committedAt: 1_020_000 },
            now: 1_020_000 + 300_001,
        });
        expect(t4Expired.report.memory?.placement).toEqual({
            action: "rebuilt",
            reason: "ttl_expired",
            midTermIncluded: false,
        });

        const e1Big = anchoredEvent("e1", messages, ["m1", "m2"], { title: "Watch 1", summary: "S".repeat(310) });
        const e2Smaller = anchoredEvent("e2", messages, ["m3", "m4"], { title: "Watch 2", summary: "S".repeat(170) });
        const t5Base = await send({
            ada: makeAda("Archivist"),
            events: [e1Big],
            now: 2_000_000,
            maxContext: 10_000,
        });
        const t5Budget = await send({
            ada: makeAda("Archivist"),
            events: [e1Big, e2Smaller],
            previous: { ...t5Base.memoryPlacement!, committedAt: 2_000_000 },
            now: 2_010_000,
            maxContext: 1100,
        });
        expect(t5Budget.report.memory?.placement).toEqual({
            action: "rebuilt",
            reason: "budget_pressure",
            midTermIncluded: false,
        });

        const e2Flush = anchoredEvent("e2", messages, ["m3", "m4"], { title: "Watch 2", summary: "S".repeat(260) });
        const t5Flush = await send({
            ada: makeAda("Archivist"),
            events: [e1Big, e2Flush],
            previous: { ...t5Base.memoryPlacement!, committedAt: 2_000_000 },
            now: 2_010_000,
            maxContext: 10_000,
            policy: { prefixFlushTokens: 256 },
        });
        expect(t5Flush.report.memory?.placement).toEqual({
            action: "rebuilt",
            reason: "longTerm_flush",
            midTermIncluded: false,
        });

        const unsplit = await send({
            ada: makeAda("Royal cartographer"),
            events: [e1],
            now: 3_000_000,
            useDynamicSlot: false,
        });
        expect(unsplit.report.memory?.placement).toEqual({ action: "unsplit" });
    });

    it("protects system, long-term memory, lorebook, and pre-dynamic history within four Claude cache markers on hybrid presets", async () => {
        const ada = makeSplitCharacter("ada", "Ada", "always");
        const loreEntries: loreBook[] = [
            {
                key: "always",
                secondkey: "",
                comment: "World",
                mode: "normal",
                alwaysActive: true,
                selective: false,
                insertorder: 1,
                content: "Harbor law requires a lighted lantern.",
            },
        ];
        const assembly = structuredAssembly({
            greeting: "",
            messages: fiveMessages,
            records: storedRecords({ pages: [ada], stage: ["ada"] }),
            settings: { laneTargets: { flow: 0, pages: 0, events: 0, evidence: 0, threads: 0 } },
            db: { automaticCachePoint: true, aiModel: "claude-sonnet-4-5-20250929" },
            promptSettings: { loreCacheMode: "snapshot" },
            template: [
                { type: "plain", type2: "main", role: "system", text: "System rules" },
                { type: "memory", innerFormat: USER_LONG_TERM_INNER_FORMAT },
                { type: "lorebook" },
                { type: "chat", rangeStart: 0, rangeEnd: -2 },
                { type: "dynamic" },
                { type: "chat", rangeStart: -2, rangeEnd: "end" },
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

        const out = await assembly.run();
        expect(markedIndexes(out.formated)).toEqual([0, 1, 2, 5]);
        const wire = toClaudeWireBody(out.formated, "claude-sonnet-4-5-20250929");
        limitCacheControls(wire);
        expect(getClaudeCacheControls(wire)).toHaveLength(4);
        expect(wire.system![0].cache_control).toEqual({ type: "ephemeral" });
        expect(wire.system![1].cache_control).toEqual({ type: "ephemeral" });
        expect(wire.system![2].cache_control).toEqual({ type: "ephemeral" });
    });
});
