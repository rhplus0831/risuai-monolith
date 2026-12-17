import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, vi } from "vitest";
import { historyDigest, parseContextReport } from "../../../shared/contextReport.ts";
import type { Chat, Message } from "../../../shared/database.ts";
import { createHypaV3Preset } from "../../../shared/hypaV3Presets.ts";
import type { LoreActive } from "../../../shared/lore/activation.ts";
import type { OpenAIChat } from "../../../shared/openai.ts";
import { resolveModelInfo } from "../../../shared/llm/models.ts";
import type { PromptItem } from "../../../shared/prompt.ts";
import { ChatTokenCounter } from "../../../shared/prompt/chatTokens.ts";
import { assemblePrompt, type AssemblyHost, type AssemblyMemoryJob } from "../prompt/assemble.ts";
import type { MemoryHost } from "../prompt/memory/host.ts";
import { normalizePreset } from "../../../shared/presets.ts";

// Shared deterministic counter and assembly fixtures for the context report tests.

export const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");
const FIXTURES = path.join(import.meta.dirname, "fixtures/baseline");
export const readJson = (file: string) => JSON.parse(readFileSync(path.join(FIXTURES, file), "utf8"));

export type Fixture = { name: string; chaId: string; chatId: string; settings?: Record<string, unknown> };

export const scenario = readJson("scenario.json") as {
    environment: { randomSeed: number; viewport: { width: number; height: number }; locale: string };
    baseSettings: Record<string, unknown>;
    personas: Record<string, unknown>[];
    presets: Record<string, unknown>[];
    characters: Record<string, any>[];
    prompts: Fixture[];
};

// The report `assemblePrompt` writes into `generationInfo.context` (`shared/contextReport.ts`),
// under a deterministic counter: one character is one token, three tokens of overhead per message,
// names uncounted. Every expected number in the tests is computed by hand from the texts, never from
// the assembler's own sums.
export type Entry = { chatId: string; data: string; role?: Message["role"]; disabled?: Message["disabled"] };
export type Options = {
    messages: Entry[];
    /** The character's first message; the default is "Hi!" (6 tokens). */
    greeting?: string;
    /** The character's example dialogue (`exampleMessage`). */
    examples?: string;
    /** The prompt template; `null` runs the legacy (no-template) path. */
    template?: PromptItem[] | null;
    maxContext?: number;
    db?: Record<string, unknown>;
    promptSettings?: Record<string, unknown>;
    character?: Record<string, unknown>;
    lore?: LoreActive[];
    editRequest?: (formated: OpenAIChat[]) => OpenAIChat[];
    hypaV3?: boolean;
    memoryMode?: "hypaV3" | "structuredMemory";
    memoryJob?: AssemblyMemoryJob;
    /** The memory host's embeddings; the default fails on any use. */
    embeddings?: MemoryHost["embeddings"];
    /** The memory host's summary requests; the default fails on any use. */
    request?: MemoryHost["request"];
    /** Apply memory writes to the chat; the default drops them. */
    storeMemory?: boolean;
    /** The host's inlay reads; the default finds none. */
    readInlay?: AssemblyHost["readInlay"];
};
export const CHAT_CARD: PromptItem = { type: "chat", rangeStart: 0, rangeEnd: "end" };

/** Recount the returned prompt independently of the assembler's running total. */
export async function countPromptTokens(tokenizer: ChatTokenCounter, chats: readonly OpenAIChat[]) {
    let total = 0;
    for (const chat of chats) total += await tokenizer.tokenizeChat(chat);
    return total;
}

// Nine rejected entries, the first with an 81-code-point name: the report keeps eight and
// shortens that name, or the stored report would not parse.
export const LORE_BUDGET = {
    used: 12,
    limit: 100,
    rejectedCount: 9,
    rejectedTokens: 40,
    rejected: Array.from({ length: 9 }, (_, i) =>
        i === 0 ? { name: "n".repeat(81), tokens: 32 } : { name: `entry ${i}`, tokens: 1 },
    ),
};

export function contextAssembly(options: Options) {
    const preset = createHypaV3Preset("Test", { similarMemoryRatio: 0 }, "hypa-test");
    const character = {
        ...scenario.characters[0],
        type: "character",
        chaId: "counter",
        name: "Counter",
        firstMessage: options.greeting ?? "Hi!",
        alternateGreetings: [],
        exampleMessage: options.examples ?? "",
        desc: "",
        personality: "",
        scenario: "",
        additionalText: "",
        bias: [],
        depth_prompt: { depth: 0, prompt: "" },
        supaMemory: options.hypaV3 === true,
        systemPrompt: "",
        replaceGlobalNote: "",
        ...options.character,
    } as unknown as AssemblyHost["speaker"];
    const inferredMode: Chat["memoryMode"] =
        options.memoryMode ??
        (options.db?.memoryAlgorithmType === "structuredMemory"
            ? "structuredMemory"
            : options.hypaV3 === true || options.db?.hypaV3 === true
              ? "hypaV3"
              : undefined);
    const chat: Chat = {
        id: "k",
        fmIndex: -1,
        name: "Counter",
        note: "",
        localLore: [],
        ...(inferredMode ? { memoryMode: inferredMode } : {}),
        message: options.messages.map(({ chatId, data, role, disabled }) => ({
            chatId,
            data,
            role: role ?? "user",
            ...(disabled === undefined ? {} : { disabled }),
        })),
    };
    const tokenizer = new ChatTokenCounter(3, "noName", {
        count: async (text) => text.length,
        supportsInlayImage: () => true,
        mainModel: () => resolveModelInfo("gpt4o"),
        gptVisionQuality: () => "high",
    });
    const counts = vi.spyOn(tokenizer, "tokenizeChat");
    const db = {
        ...scenario.baseSettings,
        ...normalizePreset({}),
        aiModel: "gpt4o",
        maxContext: options.maxContext ?? 400,
        maxResponse: 10,
        bias: [],
        personaPrompt: "",
        promptPreprocess: false,
        promptInfoInsideChat: false,
        mainPrompt: "",
        globalNote: "",
        jailbreakToggle: false,
        chainOfThought: false,
        formatingOrder: [
            "main",
            "description",
            "personaPrompt",
            "chats",
            "lastChat",
            "jailbreak",
            "lorebook",
            "globalNote",
            "authorNote",
        ],
        promptTemplate: options.template === null ? undefined : (options.template ?? [CHAT_CARD]),
        promptSettings: {
            trimStartNewChat: true,
            sendName: false,
            sendChatAsSystem: false,
            ...options.promptSettings,
        },
        supaModelType: "none",
        hanuraiEnable: false,
        hypav2: false,
        hypaV3: options.hypaV3 === true,
        hypaV3Presets: [preset],
        hypaV3PresetId: preset.id,
        ...options.db,
    } as unknown as AssemblyHost["db"];
    const memory: MemoryHost = {
        db,
        tokenize: async (text) => text.length,
        request:
            options.request ??
            (async () => {
                throw new Error("No summary request runs in these tests");
            }),
        completions: async () => {
            throw new Error("No completion runs in these tests");
        },
        summarizer: async () => {
            throw new Error("No summarizer runs in these tests");
        },
        embeddings: options.embeddings ?? ({ db: {} } as unknown as MemoryHost["embeddings"]),
        regex: async () => {
            throw new Error("No regex runs in these tests");
        },
        parse: (text) => text,
        parseChatML: () => null,
        userName: () => "User",
        progress() {},
        random: () => 0,
        redact: (text) => text,
        fence() {},
        signal: new AbortController().signal,
    };
    const host: AssemblyHost = {
        db,
        owner: character,
        speaker: character,
        chatRef: { chaId: "counter", chatId: "k" },
        parse: (text) => text,
        chat: () => chat,
        findCharacter: () => character,
        userName: () => "User",
        personaPrompt: () => "",
        activateLore: async () => ({
            actives: options.lore ?? [],
            matchLog: [],
            budget: { ...LORE_BUDGET },
            scanned: [],
        }),
        scripts: {
            process: async (_char, data) => ({ data, emoChanged: false }),
            editRequest: async (_char, messages) => messages,
        },
        runStartTrigger: async () => null,
        runEditRequest: async (messages) => (options.editRequest ? options.editRequest(messages) : messages),
        readInlay: options.readInlay ?? (async () => null),
        readAsset: async () => null,
        moduleAssets: () => [],
        moduleToggles: () => "",
        runCurrentChatFunction() {},
        setLastMemory() {},
        memoryTrim: { enabled: () => false, confirm: async () => "trim" },
        memory,
        writeMemory(build) {
            const patch = options.storeMemory ? build(chat) : null;
            if (patch) {
                Object.assign(chat, patch);
            }
        },
        endMemoryProgress() {},
        stage() {},
        captionImage: async () => {
            throw new Error("Images must remain multimodal");
        },
        tokenizer,
        tokenScope: "counting",
        getModelInfo: (id) => resolveModelInfo(id),
        fence() {},
        memoryJob: options.memoryJob ?? {
            ...selectOnlyJob,
            preview: false,
            input: true,
            tasks: false,
            readSource: () => ({
                messages: chat.message,
                fmIndex: chat.fmIndex,
                greeting: chat.firstMessageDisabled ? undefined : character.firstMessage,
            }),
        },
    };
    /** Runs the assembly and returns the prompt with its report, which must also parse as stored. */
    const run = async (input: { continue?: boolean; continueMessageId?: string } = {}) => {
        const result = await assemblePrompt(host, {
            chatAdditonalTokens: 3,
            continue: input.continue ?? false,
            ...(input.continueMessageId !== undefined ? { continueMessageId: input.continueMessageId } : {}),
            generationId: "counting",
            stageTimings: { stage1Duration: 0, stage2Duration: 0 },
        });
        expect(result.type, JSON.stringify(result)).toBe("prompt");
        if (result.type !== "prompt") throw new Error(JSON.stringify(result));
        const report = result.generationInfo.context!;
        expect(report).toBeDefined();
        expect(parseContextReport(JSON.parse(JSON.stringify(report)))).toEqual(report);
        expect(report.input).toBe(result.generationInfo.inputTokens);
        expect(report.input).toBe(report.adjustment + report.sections.reduce((sum, row) => sum + row.tokens, 0));
        return {
            report,
            generationInfo: result.generationInfo,
            formated: result.formated,
            texts: result.formated.map((entry) => entry.content),
            memoryBlock: result.memoryBlock,
            memoryPlacement: result.memoryPlacement,
            lorePlacement: result.lorePlacement,
        };
    };
    return { run, chat, counts, host };
}

/** The report's fixed parts for this fixture. */
export const fixed = (chat: Chat, maxContext = 400) => ({
    v: 1 as const,
    maxContext,
    maxResponse: 10,
    lore: {
        budgetUsed: 12,
        budget: 100,
        rejectedCount: 9,
        rejectedTokens: 40,
        rejected: [
            { name: "n".repeat(79) + "…", tokens: 32 },
            ...Array.from({ length: 7 }, (_, i) => ({ name: `entry ${i + 1}`, tokens: 1 })),
        ],
        active: 0,
    },
    tokenScope: "counting",
    historyDigest: historyDigest(chat.message),
});

/** A preview's memory side with a task service: the HypaV3 step selects only. */
export const selectOnlyJob: AssemblyMemoryJob = {
    preview: true,
    input: false,
    tasks: true,
    sourceGeneration: () => undefined,
    vectorInput: () => {
        throw new Error("A preview schedules no vector warming");
    },
    readSource: () => null,
    blockingReason: () => null,
    confirmGap: async () => {
        throw new Error("A preview asks no gap question");
    },
    markStopped() {},
    acquireWriter: async () => {
        throw new Error("A select-only step takes no writer lease");
    },
    openRun: () => ({ update() {}, close() {}, registerStop: () => null }),
    taskInput: () => null,
    structuredMemory: {
        records: () => ({ events: [], threads: [], pages: [], stage: [], runs: [], paused: false }),
        taskInput: () => null,
        recordGap: async () => {
            throw new Error("A preview records no gap");
        },
    },
};
/** Five 20-character messages after the greeting (23 tokens each). */
export const fiveMessages = Array.from({ length: 5 }, (_, i) => ({
    chatId: `m${i + 1}`,
    data: String.fromCharCode(97 + i).repeat(20),
    role: (i % 2 ? "char" : "user") as Message["role"],
}));
