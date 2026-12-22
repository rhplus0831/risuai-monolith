import { expect } from "vitest";
import type { loreBook } from "../../../shared/database.ts";
import { DEFAULT_DYNAMIC_COMPACTION_POLICY, type DynamicCompactionPolicy } from "../../../shared/dynamicCompaction.ts";
import { activateLore } from "../../../shared/lore/activation.ts";
import type { OpenAIChat } from "../../../shared/openai.ts";
import type { PromptItem } from "../../../shared/prompt.ts";
import type { MemoryEvent, MemoryPage, MemoryThread } from "../../../shared/structuredMemory.ts";
import { messageSourceHash } from "../data/memoryStore.ts";
import { assemblePrompt } from "../prompt/assemble.ts";
import { commitDynamicSection, type DynamicSection } from "../prompt/dynamicSection.ts";
import type { LoreSnapshot } from "../prompt/lorePlacement.ts";
import type { MemoryHost } from "../prompt/memory/host.ts";
import type { PlacementPolicy, PlacementSnapshot } from "../prompt/memory/structured/placementState.ts";
import { contextAssembly, countPromptTokens, type Entry, selectOnlyJob } from "./assembleHarness.ts";
import { createNodeCbsEvaluator } from "./cbsHost.ts";
import { memoryRecords } from "./memoryFixtures.ts";

// Consecutive sends of one chat through `assemblePrompt`, each continuing the placement states the last
// committed one left, with real lore activation, CBS and memory selection over records the test holds.

export function loreEntry(content: string, fields: Partial<loreBook> = {}): loreBook {
    return {
        key: "fog",
        secondkey: "",
        comment: "",
        mode: "normal",
        alwaysActive: false,
        selective: false,
        insertorder: 100,
        content,
        ...fields,
    };
}

export function charPage(
    id: string,
    title: string,
    identity: string,
    contextMode: MemoryPage["contextMode"] = "auto",
): MemoryPage {
    const [base] = memoryRecords([id], "placeholder").pages;
    return {
        ...base,
        type: "character",
        title,
        contextMode,
        sections: [{ ...base.sections[0], heading: "identity", body: identity }],
        relationships: [],
        entries: [],
    };
}

export function settledEvent(
    id: string,
    summary: string,
    messages: readonly Entry[],
    sourceIds: readonly string[],
    fields: Partial<MemoryEvent> = {},
): MemoryEvent {
    const byId = new Map(
        messages.map((message, index) => [
            message.chatId,
            { message: { ...message, role: message.role ?? "user" }, index },
        ]),
    );
    return {
        ...memoryRecords([id], summary).events[0],
        title: id,
        summary,
        createdRevision: 1,
        sources: sourceIds.map((messageId) => {
            const entry = byId.get(messageId)!;
            return { messageId, index: entry.index, hash: messageSourceHash(entry.message) };
        }),
        ...fields,
    };
}

export function placementHarness(arg: {
    template: PromptItem[];
    lore: loreBook[];
    pages?: MemoryPage[];
    events?: MemoryEvent[];
    threads?: MemoryThread[];
    messages?: Entry[];
    policy?: Partial<PlacementPolicy>;
    ttlMs?: number;
    maxContext?: number;
    windowTurns?: number;
    stage?: string[];
    aiModel?: string;
    loreCacheMode?: "off" | "split" | "snapshot";
    laneSplit?: "auto" | "manual";
    firstMessageDisabled?: boolean;
    /** What the chat runs instead of Structured Memory: nothing, or HypaV3 selecting from what is stored. */
    memory?: false | "hypaV3";
    /** Sends the `dynamic` card's section, under the default compaction policy with these settings over it. */
    section?: Partial<DynamicCompactionPolicy>;
    /** The lorebook's token budget; 1,000 by default. */
    loreBookToken?: number;
}) {
    const messages: Entry[] = arg.messages ?? [
        { chatId: "u1", role: "user", data: "m1" },
        { chatId: "a1", role: "char", data: "r1" },
        { chatId: "u2", role: "user", data: "fog" },
    ];
    let pages = arg.pages ?? [];
    let trash: MemoryPage[] = [];
    let events = arg.events ?? [];
    let threads = arg.threads ?? [];
    let stage = arg.stage ?? [];
    let loreEntries = arg.lore;
    const ttlMs = arg.ttlMs ?? 300_000;
    const policy: Partial<PlacementPolicy> = {
        estimatedCacheTtlMs: ttlMs,
        prefixFlushItems: 8,
        prefixFlushTokens: 1200,
        ...arg.policy,
    };

    const { host, chat } = contextAssembly({
        messages,
        template: arg.template,
        promptSettings: { loreCacheMode: arg.loreCacheMode ?? "snapshot" },
        maxContext: arg.maxContext ?? 8000,
        hypaV3: arg.memory !== false,
        ...(arg.memory === "hypaV3" ? { memoryMode: arg.memory, memoryJob: { ...selectOnlyJob } } : {}),
        db: {
            ...(arg.memory === undefined ? { memoryAlgorithmType: "structuredMemory" } : {}),
            ...(arg.aiModel ? { aiModel: arg.aiModel } : {}),
        },
        embeddings: { db: {}, redact: (text: string) => text } as unknown as MemoryHost["embeddings"],
    });
    if (arg.firstMessageDisabled) {
        chat.firstMessageDisabled = true;
    }
    const preset = host.db.hypaV3Presets[0];
    preset.settings.memoryTokensRatio = 0.4;
    preset.settings.structured = {
        ...(preset.settings.structured ?? {}),
        windowTurns: arg.windowTurns ?? 1,
        flowKeyLineEvents: 0,
        laneSplit: arg.laneSplit ?? "manual",
        ...(arg.laneSplit === "auto"
            ? {}
            : {
                  laneTargets: {
                      flow: 1200,
                      pages: 1200,
                      events: 0,
                      evidence: 0,
                      threads: 400,
                  },
              }),
    };
    chat.scriptstate = { $season: "Fall", $mood: "Calm" };
    const persona = { id: "p", name: "Ari", icon: "", personaPrompt: "" };
    chat.bindedPersona = persona.id;
    host.db.personas = [persona];
    host.db.characters = [{ ...host.owner, chats: [chat], chatPage: 0 }];
    host.parse = createNodeCbsEvaluator(host.db, { selectedCharID: 0 }).risuChatParser;

    const vars = new Map<string, string>();
    host.activateLore = (settings) =>
        activateLore(
            {
                character: { name: host.owner.name, globalLore: loreEntries },
                chat,
                moduleLorebooks: [],
                loreBookDepth: 1,
                loreBookToken: arg.loreBookToken ?? 1000,
                userName: persona.name,
                ...settings,
            },
            {
                findCharacterName: (id) => host.findCharacter(id).name,
                parseCBS: host.parse,
                tokenize: host.memory.tokenize,
                getChatVar: (key) => vars.get(key) ?? "null",
                setChatVar: (key, value) => void vars.set(key, value),
                pickHashRand: (seed, text) => seed + text.length,
                testRegex: (pattern, flags, text) => new RegExp(pattern, flags).test(text),
            },
        );

    const baseStructured = host.memoryJob.structuredMemory;
    let previousLore: LoreSnapshot | undefined;
    let previousMemory: PlacementSnapshot | undefined;
    let previousSection: DynamicSection | undefined;
    let now = 1_000_000;
    let sent = 0;

    async function sendRaw(
        lastText: string,
        opts: {
            elapsed?: number;
            loreTtlMs?: number;
            memoryForceRebuild?: boolean;
            memoryTtlMs?: number;
            sectionTtlMs?: number;
            /** A person asked for a compaction. */
            compact?: boolean;
            skipCommit?: boolean;
            toolSchemaTokens?: number;
            insertedMessages?: OpenAIChat[];
            editRequest?: (formated: OpenAIChat[]) => OpenAIChat[];
        } = {},
    ) {
        chat.message.at(-1)!.data = lastText;
        now += opts.elapsed ?? 1000;
        host.toolSchemaTokens = opts.toolSchemaTokens !== undefined ? async () => opts.toolSchemaTokens! : undefined;
        host.insertedMessages = opts.insertedMessages;
        host.lorePlacement = { previous: previousLore, now, ttlMs: opts.loreTtlMs ?? ttlMs };
        if (arg.section) {
            const sectionPolicy = { ...DEFAULT_DYNAMIC_COMPACTION_POLICY, ...arg.section };
            host.dynamicSection = {
                committed: previousSection,
                compact: opts.compact,
                now,
                ttlMs: opts.sectionTtlMs ?? ttlMs,
                policy: () => sectionPolicy,
            };
        }
        host.memoryJob.structuredMemory = {
            ...baseStructured,
            records: () => ({
                ...baseStructured.records(),
                pages,
                trash,
                events,
                threads,
                stage,
            }),
            placement: {
                previous: previousMemory,
                now,
                policy: opts.memoryTtlMs !== undefined ? { ...policy, estimatedCacheTtlMs: opts.memoryTtlMs } : policy,
                ...(opts.memoryForceRebuild ? { forceRebuild: true } : {}),
            },
        };
        const { runEditRequest } = host;
        const { editRequest } = opts;
        if (editRequest) host.runEditRequest = async (formated) => editRequest(formated);
        try {
            return await assemblePrompt(host, {
                chatAdditonalTokens: 3,
                continue: false,
                generationId: `coord-${++sent}`,
                stageTimings: { stage1Duration: 0, stage2Duration: 0 },
                stopOverLoreBudget: true,
            });
        } finally {
            host.runEditRequest = runEditRequest;
        }
    }

    async function send(
        lastText: string,
        opts: {
            elapsed?: number;
            loreTtlMs?: number;
            memoryForceRebuild?: boolean;
            memoryTtlMs?: number;
            sectionTtlMs?: number;
            /** A person asked for a compaction. */
            compact?: boolean;
            skipCommit?: boolean;
            toolSchemaTokens?: number;
            insertedMessages?: OpenAIChat[];
            editRequest?: (formated: OpenAIChat[]) => OpenAIChat[];
        } = {},
    ) {
        const result = await sendRaw(lastText, opts);
        if (result.type !== "prompt") throw new Error(JSON.stringify(result));
        if (!opts.skipCommit) {
            if (result.lorePlacement) previousLore = { ...result.lorePlacement, committedAt: now };
            if (result.memoryPlacement) previousMemory = { ...result.memoryPlacement, committedAt: now };
            previousSection = result.dynamicSection && commitDynamicSection(result.dynamicSection, now);
        }
        const report = result.generationInfo.context!;
        expect(report.input).toBe(await countPromptTokens(host.tokenizer, result.formated));
        return {
            report,
            formated: result.formated,
            texts: result.formated.map((m) => m.content),
            loreCache: report.lore.cache,
            memoryPlacement: report.memory?.placement,
            memorySnapshot: result.memoryPlacement,
            loreSnapshot: result.lorePlacement,
            memoryBlock: result.memoryBlock,
            section: result.dynamicSection,
            sectionReport: report.dynamicSection,
        };
    }

    return {
        chat,
        host,
        send,
        sendRaw,
        setLore(next: loreBook[]) {
            loreEntries = next;
        },
        setPages(next: MemoryPage[], trashed: MemoryPage[] = []) {
            pages = next;
            trash = trashed;
        },
        setEvents(next: MemoryEvent[]) {
            events = next;
        },
        setThreads(next: MemoryThread[]) {
            threads = next;
        },
        /** Adds messages to the end of the chat; the next send writes its text into the last one. */
        addMessages(...next: Entry[]) {
            chat.message.push(...next.map((entry) => ({ ...entry, role: entry.role ?? "user" })));
        },
        /** The section the last committed send left. */
        committedSection: () => previousSection,
        /** Loses the committed section, as a restart does. */
        loseSection() {
            previousSection = undefined;
        },
        setStage(next: string[]) {
            stage = next;
        },
        setLaneTargets(targets: { flow: number; pages: number; events: number; evidence: number; threads: number }) {
            preset.settings.structured!.laneTargets = targets;
        },
    };
}
