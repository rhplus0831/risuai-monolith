import { chatMemoryAlgorithm, chatMemoryEnabled, type ChatMemorySettings } from "../../../shared/chatMemory.ts";
import { isDeepStrictEqual } from "node:util";
import { withoutHiddenCalls } from "../../../shared/cbs/comments.ts";
import type { CbsParseArg } from "../../../shared/cbs/evaluator.ts";
import { inlayScreenGenData } from "../../../shared/characters.ts";
import {
    CONTEXT_MEMORY_PLACEMENT_REASONS,
    type ContextLoreCacheReason,
    type ContextMemoryPlacement,
    type ContextMemoryPlacementReason,
    type ContextReport,
    type ContextSectionKind,
    type ContextTrimEntry,
    eligibleHistory,
    historyDigest,
    type LoreBudgetStop,
    reportedLoreRejections,
} from "../../../shared/contextReport.ts";
import type {
    Chat,
    character,
    Database,
    Message,
    MessageGenerationInfo,
    MessagePresetInfo,
} from "../../../shared/database.ts";
import { greetingText } from "../../../shared/greetings.ts";
import {
    type HypaV3Budget,
    type HypaV3BudgetReduction,
    selectedHypaV3Preset,
    summarizesLocally,
} from "../../../shared/hypaV3Presets.ts";
import { LLMFlags, type LLMModel } from "../../../shared/llm.ts";
import { interceptionMessages } from "../../../shared/llm/interception.ts";
import { refusesPrefill } from "../../../shared/llm/models.ts";
import type { LoreActivation, LoreActive, LoreScanned } from "../../../shared/lore/activation.ts";
import type {
    GenerationErrorCode,
    GenerationStage,
    MemoryBlockingReason,
    MemoryGapChoice,
    MemoryTaskInput,
    MemoryTaskBase,
    StructuredMemoryTaskInput,
    SummaryWriterLease,
} from "../../../shared/jobs.ts";
import { mergeHypaV3SelectionWrite, type SerializableHypaV3Data } from "../../../shared/memory.ts";
import type { MultiModal, OpenAIChat } from "../../../shared/openai.ts";
import {
    checkDynamicSlotPreference,
    hasDynamicSlot,
    type PromptItem,
    type PromptItemPlain,
    type PromptItemTyped,
} from "../../../shared/prompt.ts";
import type { ChatTokenCounter } from "../../../shared/prompt/chatTokens.ts";
import { imageTokenModel, openAIImageAdapter } from "../../../shared/prompt/imageTokens.ts";
import {
    parseToggleSyntax,
    resolveGlobalChatVar,
    toggleDefinitionsText,
    toggleStorageKey,
    valueToggles,
} from "../../../shared/prompt/toggles.ts";
import {
    type CharacterSectionSlot,
    type MemoryManifestItem,
    type MemoryGreetingSource,
    type MemoryReceipt,
    normalizeStructuredMemorySettings,
    STRUCTURED_MEMORY_ALGORITHM,
} from "../../../shared/structuredMemory.ts";
import type { MemoryControl } from "../jobs/generationJobs.ts";
import {
    continuesSection,
    dynamicFrontHash,
    type DynamicPlacement,
    type DynamicSectionOptions,
    findDynamicEntries,
    planDynamicPlacement,
    reportDynamicSection,
    selectionWithoutTags,
} from "./dynamicPlacement.ts";
import { type DynamicCommitExtras, type DynamicSection, measureDynamicSection } from "./dynamicSection.ts";
import { HypaProcesser } from "./embeddings.ts";
import {
    loreDynamicKeys,
    loreDynamicSelection,
    type LoreDynamicSelection,
    type LoreDynamicTaken,
    retainedLoreDynamicItems,
    retainedLoreSourceText,
} from "./loreDynamicItems.ts";
import {
    composeLoreSnapshot,
    DEFAULT_LORE_CACHE_TTL_MS,
    loreCachePlacement,
    loreCacheReason,
    loreCardEntries,
    loreCardHash,
    loreEntryIdentities,
    lorePrefixHash,
    loreSnapshotReasons,
    loreTextHash,
    splitLore,
    type LoreCardEntry,
    type LoreSlot,
    type LoreSnapshot,
    type LoreSnapshotNext,
    type LoreSnapshotOptions,
} from "./lorePlacement.ts";
import type { MemoryHost, MemoryTokenizer } from "./memory/host.ts";
import {
    appliedHypaV3Summaries,
    blankEntry,
    createHypaV3SourceValidator,
    emptyHypaV3Execution,
    executeHypaV3Plan,
    getCurrentHypaV3Preset,
    type HypaV3Checkpoint,
    type HypaV3CurrentSource,
    type HypaV3EntrySource,
    type HypaV3ExecutionHooks,
    type HypaV3ExecutionResult,
    type HypaV3Prepared,
    type HypaV3PrepareOptions,
    type HypaV3Room,
    type HypaV3SelectOptions,
    type HypaV3Selection,
    hypaV3SourceHash,
    forecastHypaV3,
    type HypaV3Forecast,
    planHypaV3Summaries,
    prepareHypaV3,
    selectHypaV3,
} from "./memory/hypav3.ts";
import { MEMORY_TASK_LIMITS } from "./memory/memoryTasks.ts";
import { cardTextTokens, itemTag, stripCardItemTags } from "./memory/structured/card.ts";
import type { PlacementOptions } from "./memory/structured/placement.ts";
import type { PlacementSnapshot } from "./memory/structured/placementState.ts";
import { quietThreads } from "./memory/structured/quietThreads.ts";
import { RAW_BUFFER_GREETING_ANCHOR } from "./memory/structured/rawBuffer.ts";
import { automaticRerecords } from "./memory/structured/reconcile.ts";
import {
    type MemoryCoalesceReason,
    type MemoryRecords,
    type MemorySelected,
    type MemorySelection,
    type MemorySendManifest,
    readEntries,
    selectMemoryWithCoalesce,
    sendManifest,
    writerState,
} from "./memory/structured/step.ts";
import {
    confirmedThrough,
    confirmedWindows,
    writerGreeting,
    recordedMessages,
    writerCadence,
    writerCeiling,
} from "./memory/structured/window.ts";
import type { ScriptProcessor } from "./scripts.ts";
import { stripThoughtsBlock } from "./thoughts.ts";
import { parseChatML, type TriggerResult } from "./triggers.ts";

/**
 * The prompt of one send, assembled on the server: the body of `sendChatInner` (the former
 * `src/ts/process/index.svelte.ts`) from the prompt-info snapshot to `generationInfo`, for one
 * speaker, statement by statement with the client's order and quirks. Everything it reads of the job
 * comes through `AssemblyHost`. The memory step, `additionalInformations`, and the caption of an
 * image a model cannot take run with the job's memory services: the same gate, priority, and
 * persistence as the client's, each result written before the provider request.
 */

/** The English text of `language.errors.toomuchtoken`. */
const TOO_MUCH_TOKEN = "Error: The minimum required token is greater than the max context size.";

/** Whether a prompt entry has text or multimodals, so it counts in the final recheck and the no-memory trim question. */
const keptEntry = (chat: OpenAIChat) => chat.content !== "" || (chat.multimodals?.length ?? 0) > 0;

/**
 * With only first-system support, `reformater` folds the leading system block into its first
 * message, retaining only that message's media. Discount the replacement-role charges in that
 * block and restore the first message's system image cost. Trimming can expose a new leading
 * block, so advance both boundaries as entries disappear, including repeated history entries.
 */
function leadingSystemImageDiscount(
    chats: readonly OpenAIChat[],
    start: readonly OpenAIChat[],
    tokenizer: ChatTokenCounter,
    replacement: "user" | "assistant",
) {
    if (start.some((chat) => chat.role !== "system")) return;
    const images = (chat: OpenAIChat, role: OpenAIChat["role"]) =>
        chat.multimodals?.reduce(
            (n, media) => n + (media.type === "image" ? tokenizer.tokenizeMultiModal(media, role) : 0),
            0,
        ) ?? 0;
    const charges = new Map<OpenAIChat, number>();
    let first = 0;
    let firstCost: number | undefined;
    let end = 0;
    let total = 0;
    return (trimming: boolean, removed?: OpenAIChat) => {
        if (removed) total -= charges.get(removed) ?? 0;
        while (end < chats.length) {
            const chat = chats[end];
            if (!trimming || keptEntry(chat)) {
                if (chat.role !== "system") break;
                const cost = images(chat, replacement);
                if (cost) charges.set(chat, (charges.get(chat) ?? 0) + cost);
                total += cost;
            }
            end++;
        }
        while (trimming && first < end && !keptEntry(chats[first])) {
            first++;
            firstCost = undefined;
        }
        if (start.length || first === end) return total;
        firstCost ??= images(chats[first], "system");
        return total - firstCost;
    };
}

/** Default image instructions for characters with `prebuiltAssetCommand` enabled. */
const PREBUILT_ASSET_COMMAND = `
<Image Tag Instruction>Insert HTML image tags between paragraphs based on context.
Set src as keywords from the list below that matches current character, outfit, situation sentiment and etc.
print as many different images as possible. Use only available keywords.
if there are no matching keywords, try to put clostest matching image src.
try to put at least 1 image per output.
<keywords>{{join::{{chardisplayasset}}::,}}</keywords>
Example: <img src="{{ele::{{chardisplayasset}}::0}}">
<Image Tag Instruction>
`;

/**
 * The job services supplied by `server/src/prompt/runner.ts`: reads and writes stay in the job's
 * scope, callbacks use its owner channel, and token counting and memory services share its request
 * configuration and abort fence. Assembly does not acquire an independent job or owner.
 */
export type AssemblyHost = {
    /** The job's database projection (the preset's fields forwarded). */
    db: Database;
    /** The chat's owner (`nowChatroom`). */
    owner: character;
    /** The character replying (`currentChar`). */
    speaker: character;
    chatRef: { chaId: string; chatId: string };
    /** `risuChatParser` with the job's chat as its default `chatRef`. */
    parse(text: string, arg?: CbsParseArg): string;
    /** The job's current chat (`chatNow()`), including local edits when its scope is detached. */
    chat(): Chat;
    /** Full source snapshot when the prompt view temporarily hides a reroll carrier. */
    durableChat?(): Chat | undefined;
    /** The stored speaker's name, or "Unknown Character" when no eligible character resolves. */
    findCharacter(id: string | undefined): Pick<character, "name">;
    /** `getUserName(chatRef)`, `getPersonaPrompt(chatRef)`. */
    userName(): string;
    personaPrompt(): string;
    /**
     * `loadLoreBookV3Prompt(chatRef)` of the chat as stored now. With `stopOverBudget`, an
     * activation whose budget pass rejects an entry without `@@ignore_on_max_context` comes back
     * `stopped`, with no active and no flag written.
     */
    activateLore(options?: { stopOverBudget?: boolean }): Promise<LoreActivation>;
    scripts: ScriptProcessor;
    /** The `start` trigger on a copy of the chat, applied; null for an OOC preview. */
    runStartTrigger(): Promise<TriggerResult | null | undefined>;
    /** `runLuaEditTrigger(currentChar, "editRequest", formated)`. */
    runEditRequest(formated: OpenAIChat[]): Promise<OpenAIChat[]>;
    /** `getInlayAsset`. With a captioner, images return as `caption` entries. */
    readInlay(
        id: string,
        caption?: (dataUrl: string) => Promise<string>,
    ): Promise<{ type: string; data: string; width?: number; height?: number } | null>;
    /** The PNG data URL of a stored asset, or null when missing. */
    readAsset(path: string): Promise<string | null>;
    /** `getModuleAssets(chatRef)`. */
    moduleAssets(): readonly (readonly [string, string, string])[];
    /** `getModuleToggles(chatRef)`. */
    moduleToggles(): string;
    /** `runCurrentChatFunction`: every message through CBS with variables, the changed ones written. */
    runCurrentChatFunction(): void;
    /** Sets or removes the chat's `lastMemory` (the no-memory trim). */
    setLastMemory(memo: string | undefined): void;
    /**
     * The no-memory trim question of the job. `enabled`: the user turned the owner's memory on in
     * this job (the job's `owner` is a frozen projection). `confirm`: asked when a memory method is
     * set, the owner's memory is off, and the trim would cut chat history; "memory" to run memory
     * instead (the toggle is on now), "trim" to trim as before. One answer serves the whole job.
     */
    memoryTrim: { enabled(): boolean; confirm(): Promise<"memory" | "trim"> };
    /** The memory algorithms' services of this run (`memory-on-server`). */
    memory: MemoryHost;
    /**
     * `setChatMeta(chatTarget, set)` of the memory step: `build` gets the chat as stored now (read
     * again right before the write, in the same turn) and returns the fields to set (nothing for
     * null). A value an algorithm computed before an await is placed onto that stored value
     * (`mergeHypaV3Write`), never written over it.
     */
    writeMemory(build: (chat: Chat) => Record<string, unknown> | null): void;
    /** The memory step ended (a result, an error, an abort): a progress notice left open is closed. */
    endMemoryProgress(): void;
    /** Reports the job's presentation stage during assembly. */
    stage(stage: GenerationStage): void;
    /** `runImageCaption` describes an image the selected model cannot take. */
    captionImage(dataUrl: string): Promise<string>;
    tokenizer: ChatTokenCounter;
    /**
     * Lists and estimates this request's tool schemas once, just before the final token recheck, or before
     * the `editRequest` hooks when the prompt has a dynamic section, which is fitted to them.
     */
    toolSchemaTokens?: () => Promise<number>;
    /**
     * The messages the reply request's request layer will insert (Request Interception). They are
     * not part of the assembled prompt: the final token recheck counts them and keeps that many
     * tokens free, like the tool schemas.
     */
    insertedMessages?: readonly OpenAIChat[];
    /** `tokenizerIdentityKey` of the scope `tokenizer` counts with (the context report's `tokenScope`). */
    tokenScope: string;
    getModelInfo(id: string): LLMModel;
    /** Raises after an abort or a latched failure (after every await). */
    fence(): void;
    /** The job's memory services, including when background tasks are disabled. */
    memoryJob: AssemblyMemoryJob;
    /**
     * What `promptSettings.loreCacheMode: "snapshot"` reuses: the chat's previous lore snapshot, the
     * assumed cache lifetime and the send's time. Absent: no previous snapshot, the default lifetime.
     */
    lorePlacement?: LoreSnapshotOptions;
    /**
     * The section the template's first `dynamic` card sends (`dynamicPlacement.ts`): the chat's last
     * committed one, the compaction policy and the send's time. Absent: the card sends the memory card's
     * own text and the lore tail.
     */
    dynamicSection?: DynamicSectionOptions;
};

/** The source snapshot is hashed only for an in-job validation or an actual hand-off. */
type CapturedHypaV3Input = Omit<MemoryTaskInput, "sources"> & { sources(): HypaV3EntrySource[] };
export type MemoryTaskHandOff = { input: CapturedHypaV3Input | StructuredMemoryTaskInput; due: boolean };

/** What the memory steps ask of their job. */
export type AssemblyMemoryJob = {
    /** A `preview` or `previewPrompt` job. */
    preview: boolean;
    /** A send, continue, or reroll job. */
    input: boolean;
    /**
     * Whether the job has a memory task service. Without one every HypaV3 step summarizes inside the
     * job (blocking); with one a preview and an input job without a blocking reason select only.
     */
    tasks: boolean;
    /** The source generation of the chat snapshot `chat()` returned last, read with it. */
    sourceGeneration(): number | undefined;
    /** Captures a cache-only input without needing a writer window or confirmation ceiling. */
    vectorInput(sourceGeneration: number): MemoryTaskBase;
    /**
     * The chat as stored now with its owner's stored greeting (a source validation's read), or null
     * when the chat or the owner is gone. Synchronous.
     */
    readSource(): HypaV3CurrentSource | null;
    /** Why the summary requests must run inside this job: a Plugin `memory` model, a `request` trigger; or null. */
    blockingReason(): MemoryBlockingReason | null;
    /** The job's `memoryGap` question (asked at most once a job; see the runner's `confirmMemoryGap`). */
    confirmGap(payload: { gapTokens: number; plannedCalls: number }): Promise<MemoryGapChoice>;
    /** The owner stopped an initial run: the job's later steps select only. */
    markStopped(): void;
    /** The chat's summary writer lease (a no-op one without a service); the caller releases it. */
    acquireWriter(): Promise<SummaryWriterLease>;
    /** A new memory run of the job (a fresh `runId`): its `memoryProgress` notices. */
    openRun(phase: "blocking" | "initial" | "selection", reason: MemoryBlockingReason | null): AssemblyMemoryRun;
    /** The job's memory task input around the step's captured history, or null without a service. */
    taskInput(
        part: Pick<CapturedHypaV3Input, "history" | "sources" | "historyStart" | "currentTokens" | "sourceGeneration">,
    ): CapturedHypaV3Input | null;
    /** The Structured Memory step's side of the job. */
    structuredMemory: {
        /** The chat's records as stored now, read once (`readMemoryRecords`). Synchronous. */
        records(): MemoryRecords;
        /** The job's writer input for the chat snapshot of `sourceGeneration`, or null without a service. */
        taskInput(sourceGeneration: number, confirmedBefore: string): StructuredMemoryTaskInput | null;
        /**
         * An approved gap: the writer runs in this job (`recordGapInJob`), which answers how many windows
         * it recorded; a window that does not record only ends the run. Null, with nothing run, once the
         * job has spent this: a `generate` answer serves every later speaker and round, and only the
         * person's one start may hold up a send.
         */
        recordGap(input: StructuredMemoryTaskInput): Promise<number | null>;
        /** Optional previous placement snapshot and policy overrides for prefix reuse and order stability. */
        placement?: PlacementOptions;
    };
};

/** One memory run's progress and stop control. */
export type AssemblyMemoryRun = {
    /** An open `memoryProgress` notice: summaries done of total, or an embedding queue's text. */
    update(progress: { done: number; total: number } | { text: string }): void;
    /** Ends the run's entry (`open: false`) when a notice opened it; once. */
    close(): void;
    /** The run's stop control (`RunningJob.registerMemoryControl`), or null when the job has none. */
    registerStop(): MemoryControl | null;
};

export type AssembleInput = {
    /** The job uses an OOC exchange's anchored history; missing memory cursors get a coded alert. */
    ooc?: boolean;
    chatAdditonalTokens: number;
    continue: boolean;
    /** The message a continue extends (the runner's resolved target); absent for a preview. */
    continueMessageId?: string;
    generationId: string;
    stageTimings: { stage1Duration: number; stage2Duration: number };
    /**
     * End assembly right after lore activation, as an `alert` coded `loreOverBudget`, when the
     * budget pass leaves out an entry without `@@ignore_on_max_context`. Absent: the entries are
     * left out and the context report names them.
     */
    stopOverLoreBudget?: boolean;
};

export type AssembledPrompt =
    | {
          type: "prompt";
          formated: OpenAIChat[];
          biases: [string, number][];
          generationInfo: MessageGenerationInfo;
          promptInfo: MessagePresetInfo;
          /** The indexes in `formated` of the entries that held an item's tag, when Structured Memory read. */
          memoryBlock?: number[];
          /**
           * The memory step's task input (captured before the step) and whether work is due: the
           * summaries of HypaV3's lookahead plan, a window of the Structured Memory cadence; only for
           * an input job with a memory task service.
           */
          memoryTask?: MemoryTaskHandOff;
          /** A selection deferred record texts; independent of writer due-ness. */
          memoryVectorWarm?: MemoryTaskBase;
          /** Structured Memory placement snapshot to commit only after a successful send. */
          memoryPlacement?: PlacementSnapshot;
          /**
           * The lore snapshot to commit only after a successful send, with the time its reply request
           * started; present only when `promptSettings.loreCacheMode: "snapshot"` took effect.
           */
          lorePlacement?: LoreSnapshotNext;
          /**
           * The dynamic section the prompt transmits, to commit only after a successful send. Absent when
           * the prompt has none or no longer holds it as planned, so that the next send composes one.
           */
          dynamicSection?: DynamicSection;
          /** What the commit of `dynamicSection` records besides it, for a person's compaction between sends. */
          dynamicCommit?: DynamicCommitExtras;
      }
    /** The `start` trigger's `stopSending`: the send ends quietly. */
    | { type: "stopped" }
    /** `throwError(error)` and `return false`. */
    | { type: "error"; error: string }
    /**
     * `alertError(error)` and `return false` (Hanurai's): the send ends with the text, never as a chat
     * message. `code` names the failure when a tab tells it apart by one. `lore` comes only with the
     * code `loreOverBudget` (`AssembleInput.stopOverLoreBudget`): the budget pass's result, which
     * `error` words in English.
     */
    | { type: "alert"; error: string; code?: GenerationErrorCode; lore?: LoreBudgetStop };

/**
 * Where the card-bound lorebook entries of a send go while `promptSettings.loreCacheMode` is in
 * effect, and what assembly counted for them.
 */
type LorePlaced = {
    mode: "split" | "snapshot";
    /** Every active card-bound entry in activation order: the card with the setting off. */
    full: OpenAIChat[];
    /** The entries the `lorebook` card sends. */
    card: OpenAIChat[];
    /** The entries in `card` that are not active on this send (a reused snapshot's). */
    retained: OpenAIChat[];
    /** The entries of `full` that go to the template's `dynamic` card instead. */
    moved: OpenAIChat[];
    /** `moved` as one entry, if any has text: what the `dynamic` card sends when it sends no section. */
    tail: OpenAIChat | null;
    cardTokens: number;
    /** The part of `cardTokens` the `retained` entries take. */
    retainedTokens: number;
    tailTokens: number;
    /** `"snapshot"` only: what the card is placed from, again when a late reason joins. */
    snapshot?: {
        previous: LoreSnapshot | undefined;
        /** Why the previous card cannot be sent as it was; empty for a reuse. */
        reasons: Set<ContextLoreCacheReason>;
        entries: LoreCardEntry[];
        /** The renderings of the slots whose entry is off, by identity. */
        renderedRetained: Map<string, OpenAIChat>;
        next: Pick<LoreSnapshot, "slots" | "tail">;
        /** The hash of the entries before the card, once the format pass reached it. */
        prefix: string | null;
    };
};

/** A stopped activation's budget as the `error` terminal carries it: the first rejected entries named. */
function loreBudgetStop(budget: LoreActivation["budget"]): LoreBudgetStop {
    return {
        budgetUsed: budget.used,
        budget: budget.limit,
        rejectedCount: budget.rejectedCount,
        rejectedTokens: budget.rejectedTokens,
        rejected: reportedLoreRejections(budget.rejected),
    };
}

/**
 * The English text of a send stopped over the lore budget, for a tab that shows the job's error as
 * it is: the limit, how many entries it left out and their tokens, and the entries `stop` names.
 */
function loreBudgetStopText(stop: LoreBudgetStop): string {
    const named = stop.rejected.map(({ name, tokens }) => `${name} (${tokens})`);
    const more = stop.rejectedCount - stop.rejected.length;
    if (more > 0) {
        named.push(`and ${more} more`);
    }
    const entries = stop.rejectedCount === 1 ? "1 entry" : `${stop.rejectedCount} entries`;
    return (
        `The lorebook token limit (${stop.budget}) left out ${entries} (${stop.rejectedTokens} tokens)` +
        (named.length > 0 ? `: ${named.join(", ")}` : "")
    );
}

/**
 * `additionalInformations` of the former `src/ts/process/embedding/addinfo.ts`: the three paragraphs of the
 * character's `additionalText` nearest to the chat's first four messages.
 */
async function additionalInformations(host: AssemblyHost, char: character, chats: Chat): Promise<string> {
    const processer = new HypaProcesser(host.memory.embeddings);

    const info = char.additionalText;
    if (info) {
        const infos = info.split("\n\n");

        await processer.addText(infos);
        host.fence();
        const filteredChat = chats.message
            .slice(0, 4)
            .map((chat) => {
                let name = chat.saying ?? "";

                if (!name) {
                    if (chat.role === "user") {
                        name = host.userName();
                    } else {
                        name = char.name;
                    }
                }

                return `${name}: ${withoutHiddenCalls(chat.data)}`;
            })
            .join("\n\n");
        const searched = await processer.similaritySearch(filteredChat);
        host.fence();
        const result = searched.slice(0, 3).join("\n\n");
        return result;
    }

    return "";
}

/** `getAuthorNoteDefaultText` of `src/ts/util.ts`. */
function getAuthorNoteDefaultText(db: Database): string {
    const template = db.promptTemplate;
    if (!template) {
        return "";
    }
    for (const v of template) {
        if (v.type === "authornote") {
            return v.defaultText ?? "";
        }
    }
    return "";
}

/** `getGenerationModelString` of the former `src/ts/process/models/modelString.ts`. */
export function getGenerationModelString(db: Database, name?: string): string {
    switch (name ?? db.aiModel) {
        case "reverse_proxy":
            return "custom-" + (db.reverseProxyOobaMode ? "ooba" : db.customProxyRequestModel);
        case "openrouter":
            return "openrouter-" + db.openrouterRequestModel;
        case "nanogpt": {
            const modelLabel = db.nanogptRequestModelName || db.nanogptRequestModel;
            return "NanoGPT " + modelLabel + (db.nanogptUseSubscriptionEndpoint ? " [SUB]" : "");
        }
        case "ollama-hosted":
            return `Ollama Local ${db.ollamaModelName || db.ollamaModel}`;
        case "ollama-cloud":
            return `Ollama Cloud ${db.ollamaCloudModelName || db.ollamaCloudModel}`;
        default:
            return name ?? db.aiModel;
    }
}

/** `exampleMessage` of the former `src/ts/process/exampleMessages.ts`. */
function exampleMessage(char: character, parse: AssemblyHost["parse"]): OpenAIChat[] {
    if (char.exampleMessage === "") {
        return [];
    }
    const messages = char.exampleMessage.split("\n");
    let result: OpenAIChat[] = [];
    let currentMessage: OpenAIChat | null = null;
    function add() {
        if (currentMessage) {
            result.push(currentMessage);
        }
    }
    for (const mes of messages) {
        const trimed = mes.trim();
        const lowered = trimed.toLocaleLowerCase();
        if (lowered === "<start>") {
            add();
            result.push({ role: "system", content: "[Start a new chat]", memo: "NewChatExample" });
            currentMessage = null;
        } else if (
            lowered.startsWith("{{char}}:") ||
            lowered.startsWith("<bot>:") ||
            lowered.startsWith(`${char.name}:`)
        ) {
            add();
            currentMessage = {
                role: "assistant",
                content: trimed.split(":", 2)[1].trimStart(),
                name: "example_assistant",
            };
        } else if (lowered.startsWith("{{user}}:") || lowered.startsWith("<user>:")) {
            add();
            currentMessage = { role: "user", content: trimed.split(":", 2)[1].trimStart(), name: "example_user" };
        } else {
            if (currentMessage) {
                currentMessage.content += "\n" + trimed;
            }
        }
    }
    add();
    result = result.map((r) => ({
        role: r.role,
        content: parse(r.content, { chara: char }),
        name: r.name,
        memo: r.memo,
    }));
    return result;
}

/** Copy mutable prompt fields while sharing immutable media and text strings. */
function copyHistoryEntry(entry: OpenAIChat): OpenAIChat {
    const copy = { ...entry };
    if (entry.attr) copy.attr = entry.attr.slice();
    if (entry.thoughts) copy.thoughts = entry.thoughts.slice();
    if (entry.multimodals) copy.multimodals = entry.multimodals.map((media) => ({ ...media }));
    return copy;
}

/** `systemizeChat` of the former `src/ts/process/index.svelte.ts`. */
function systemizeChat(chat: OpenAIChat[]) {
    for (let i = 0; i < chat.length; i++) {
        if (chat[i].role === "user" || chat[i].role === "assistant") {
            const attr = chat[i].attr ?? [];
            if (chat[i].name?.startsWith("example_")) {
                chat[i].content = chat[i].name + ": " + chat[i].content;
            } else if (!attr.includes("nameAdded")) {
                chat[i].content = chat[i].role + ": " + chat[i].content;
            }
            chat[i].role = "system";
            delete chat[i].memo;
            delete chat[i].name;
        }
    }
    return chat;
}

/** The client's `safeStructuredClone` of prompt data. */
const clone = <T>(value: T): T => structuredClone(value);

/** A summary write the stored value refused (a reset, a moved cursor, a damaged value). */
const HYPAV3_WRITE_SKIPPED = "[HypaV3] The memory data changed during the summary; this summary is not saved";
/** The retryable end of a summarization whose source messages changed (D15). */
const HYPAV3_SOURCE_CHANGED =
    "[HypaV3] The chat changed during summarization: the summaries from the changed messages on were not saved. Send again to continue.";

type HypaV3StepResult =
    | { type: "error"; error: string }
    | {
          type: "done";
          chats: OpenAIChat[];
          currentTokens: number;
          /** The history entries the final re-check never removes (a select-only or initial selection's tail). */
          protectedEntries: OpenAIChat[];
          /**
           * Whether the summaries cover the history the step left out: "gap" when a trimmed selection
           * dropped non-blank uncovered history, "unknown" when the stored summaries end past the history.
           */
          coverage: "covered" | "gap" | "unknown";
          /** The preset's thresholds the step applied (`HypaV3Prepared.budget`): the memory budget and the reductions. */
          budget: HypaV3Budget;
          /**
           * For the context meter: the message ids the summaries in the prompt cover and those the
           * deferred ones cover (the greeting's is `undefined`), how far the next send is from
           * summarizing, and whether a background lookahead runs.
           */
          meter: HypaV3Meter;
          memoryTask?: { input: CapturedHypaV3Input; due: boolean };
      };

type HypaV3Meter = {
    summarizedMemos: ReadonlySet<string | undefined>;
    preparedMemos: ReadonlySet<string | undefined>;
    forecast: HypaV3Forecast;
    lookahead: boolean;
};

/** Raise the job's own end before adding the HypaV3 error prefix. */
function rethrowHypaV3(memory: MemoryHost, error: unknown): never {
    memory.fence();
    if (error instanceof Error) {
        error.message = `[HypaV3] ${error.message}`;
        throw error;
    }
    let errorMessage: string;
    try {
        errorMessage = JSON.stringify(error);
    } catch {
        errorMessage = String(error);
    }
    throw new Error(`[HypaV3] ${errorMessage}`);
}

/**
 * What a reply's receipt says when no writer run will reach it on its own: why recording is not
 * automatic (a person's adoption choice, which goes first because only that person can end it, the
 * slot or trigger that needs the tab, a local model), else that it is paused. Only the send can say
 * so: a task is handed off only when a window is due, and never for a chat that waits for that choice,
 * so under `everyK`, `tokens`, or `manual` its word would come late or never. A run that records the
 * reply replaces this. The receipt says `customPrompt` while the preset's own prompts stand in for the
 * defaults, as every receipt does then, even though this one ran no frame.
 */
function writerNotice(
    db: Database,
    job: AssemblyMemoryJob,
    { paused, adoptionHeld }: Pick<MemoryRecords, "paused" | "adoptionHeld">,
): MemoryReceipt | undefined {
    const reason = adoptionHeld
        ? "awaitingAdoption"
        : (job.blockingReason() ?? (summarizesLocally(db) ? "localSummarization" : null));
    if (!reason && !paused) {
        return undefined;
    }
    const { fineTuning } = normalizeStructuredMemorySettings(selectedHypaV3Preset(db)?.settings?.structured);
    return {
        state: reason ? "notAutomatic" : "skipped",
        reason: reason ?? "writerPaused",
        pages: [],
        refused: [],
        unverified: [],
        warnings: [],
        ...(fineTuning ? { customPrompt: true } : {}),
    };
}

type StructuredMemoryManifestMeta = Parameters<typeof sendManifest>[1];

type StructuredMemoryStepResult =
    | { type: "error"; error: string }
    | { type: "alert"; error: string; code: GenerationErrorCode }
    | {
          type: "selected";
          selected: MemorySelected;
          manifest: MemorySendManifest;
          manifestMeta: StructuredMemoryManifestMeta;
          coalesce?: (reason: MemoryCoalesceReason, tokenDelta?: number) => Promise<MemorySelection>;
          retrim?: (tokenDelta: number) => Promise<MemorySelection>;
          memoryTask?: { input: StructuredMemoryTaskInput; due: boolean };
          memoryVectorWarm?: MemoryTaskBase;
          receipt?: MemoryReceipt;
      };

/**
 * Every job reads Structured Memory with `selectMemory`, including previews and sends without
 * background tasks. A missing preset is thrown as in `hypaV3Step`. A preview marks and asks nothing.
 *
 * An input job whose trim dropped more than `gapConfirmTokens` asks whether to record the gap now, when
 * a yes could do something: history cited by a stale or retracted event counts as recorded, so a gap
 * can have no window to offer. That yes is a person's start, the one exception to a write never holding
 * up a send: the writer runs in the job once, then the records are read again and the prompt selected
 * from them, without asking again. Assembly's chat snapshot stays: a receipt changes no source hash, and
 * an edit during the run costs one send a slightly stale prompt.
 *
 * An input job with a memory task service gets the writer's hand-off, whether or not a window is due,
 * since a waiting manual start takes one that is not, and the receipt its reply carries when recording
 * will not reach it (`writerNotice`). Nothing here refuses a tab-bound memory connection or a `request`
 * trigger as `hypaV3Step` does: the task ends `skipped` with the reason, and a person starts the
 * recording, which runs in a job of its own or on the gap's yes. An event an edit marked for a re-record
 * counts as due (`automaticRerecords`), or a send with nothing else due would never hand it off; the gap
 * asks about the history a send lost, so its count and its run take no marks.
 * With no eligible user message there is no ceiling and no writer task input. Deferred record texts
 * request cache warming separately, including when no writer window is due or no ceiling exists.
 *
 * A chat that waits for a person to adopt or decline its HypaV3 summaries (`adoptionHeld`) gets neither
 * the gap's question, which a yes could not answer, nor a writer hand-off, not even a not-due one, which would
 * spend a waiting manual start on a run that records nothing. Its reply's receipt says why.
 *
 * `messages` and `sourceGeneration` are the snapshot the job's history was built from, and `ms` the
 * eligible messages that built `chats`.
 */
async function structuredMemoryStep(
    host: AssemblyHost,
    arg: {
        chats: readonly OpenAIChat[];
        historyStart: number;
        ms: readonly Message[];
        greeting: MemoryGreetingSource | null;
        messages: readonly Message[];
        /** Undefined when the snapshot was not read with one: no hand-off, and no gap run. */
        sourceGeneration: number | undefined;
        continueMessageId: string | undefined;
        currentTokens: number;
        maxContextTokens: number;
        tokenizer: MemoryTokenizer;
        useDynamicSlot: boolean;
        coalescePendingLongTerm?: MemoryCoalesceReason;
    },
): Promise<StructuredMemoryStepResult> {
    const job = host.memoryJob;
    const writer = job.structuredMemory;
    const memory = host.memory;
    const { chats, historyStart, messages, sourceGeneration, continueMessageId, maxContextTokens, tokenizer } = arg;
    const { settings } = getCurrentHypaV3Preset(memory);
    const entries = readEntries(chats.slice(historyStart), arg.ms, arg.greeting);
    const placement = writer.placement
        ? {
              ...writer.placement,
              ...(arg.coalescePendingLongTerm ? { coalescePendingLongTerm: arg.coalescePendingLongTerm } : {}),
          }
        : undefined;
    const select = (stored: MemoryRecords) =>
        selectMemoryWithCoalesce(
            {
                host: memory,
                settings,
                tokenizer,
                chats,
                historyStart,
                entries,
                messages,
                currentTokens: arg.currentTokens,
                maxContextTokens,
                continueMessageId,
                tooMuchToken: TOO_MUCH_TOKEN,
                useDynamicSlot: arg.useDynamicSlot,
                ...(placement ? { placement } : {}),
            },
            stored,
        );
    const ceiling = writerCeiling(messages, continueMessageId);
    const input =
        job.input && ceiling !== null && sourceGeneration !== undefined
            ? writer.taskInput(sourceGeneration, ceiling)
            : null;
    const vectorInput =
        job.tasks && job.input && sourceGeneration !== undefined ? job.vectorInput(sourceGeneration) : undefined;
    const cadence = writerCadence(host.db);
    const greeting = writerGreeting(host.owner, { ...host.chat(), message: messages });

    let records = writer.records();
    let session = await select(records);
    let selected = session.selection;
    if (selected.type !== "selected") {
        return selected;
    }
    let deferredRecords = selected.deferredRecordTexts > 0;
    let gap: string | undefined = selected.gapTokens > 0 ? "unasked" : undefined;
    if (
        input &&
        !records.adoptionHeld &&
        selected.gapTokens > settings.gapConfirmTokens &&
        !summarizesLocally(host.db)
    ) {
        const planned = await confirmedWindows({
            messages,
            confirmedBefore: input.confirmedBefore,
            greeting,
            recorded: recordedMessages(records.events),
            cadence,
            maxContext: input.maxContext,
            tokenizer,
            limit: MEMORY_TASK_LIMITS.maxWriterWindows,
            manual: true,
        });
        if (planned && planned.length > 0) {
            const choice = await job.confirmGap({ gapTokens: selected.gapTokens, plannedCalls: planned.length });
            memory.fence();
            gap = "continued";
            const recordedWindows = choice === "generate" ? await writer.recordGap(input) : null;
            memory.fence();
            if (recordedWindows !== null) {
                records = writer.records();
                session = await select(records);
                selected = session.selection;
                if (selected.type !== "selected") {
                    return selected;
                }
                deferredRecords ||= selected.deferredRecordTexts > 0;
                gap = recordedWindows > 0 ? "generated" : "continued";
            }
        }
    }

    const recorded = recordedMessages(records.events);
    const notice = writerNotice(host.db, job, records);
    const handsOff = job.tasks && job.input;
    let memoryTask: { input: StructuredMemoryTaskInput; due: boolean } | undefined;
    if (handsOff && input && !records.adoptionHeld) {
        const windows = await confirmedWindows({
            messages,
            confirmedBefore: input.confirmedBefore,
            greeting,
            recorded,
            cadence,
            maxContext: input.maxContext,
            tokenizer,
            limit: 1,
            rerecord: automaticRerecords(records.events, messages, cadence),
        });
        memoryTask = { input, due: (windows?.length ?? 0) > 0 };
    }
    const through = confirmedThrough(messages, ceiling, cadence.screening);
    const manifestMeta: StructuredMemoryManifestMeta = {
        confirmedThrough: through,
        writer: writerState(notice, records.runs, through, recorded.messages, records.events),
        quiet: quietThreads(
            records.events,
            records.threads,
            entries,
            recorded.messages,
            normalizeStructuredMemorySettings(settings.structured).threadReminderTurns,
        ),
        ...(gap !== undefined ? { gap } : {}),
        ...(handsOff ? { writerStage: notice?.reason ?? (memoryTask?.due ? "due" : "notDue") } : {}),
    };
    return {
        type: "selected",
        selected,
        manifest: sendManifest(selected, manifestMeta),
        manifestMeta,
        ...(session.coalesce ? { coalesce: session.coalesce } : {}),
        ...(session.retrim ? { retrim: session.retrim } : {}),
        ...(memoryTask ? { memoryTask } : {}),
        ...(deferredRecords && vectorInput ? { memoryVectorWarm: vectorInput } : {}),
        ...(handsOff && notice ? { receipt: notice } : {}),
    };
}

/**
 * The HypaV3 memory step of a job. Without a memory task service (`memoryJob.tasks`) it summarizes
 * inside the job (blocking) for every job kind. With one: a preview selects only; an input job
 * blocks when its summary requests must run in the job (`blockingReason`), else it selects only and,
 * when the history it leaves out (the gap) is over the preset's `gapConfirmTokens`, asks the owner
 * whether to summarize it now (an initial run, sequential, with the stop control) or go on. A WebLLM
 * preset skips the question because neither the job nor a background task can run its summarizer.
 *
 * Every summary is saved as it is made (checkpoints, after a source validation of its window);
 * blocking and initial runs hold the chat's summary writer lease. A refused save ends the
 * summarization: the step selects only from the memory stored now (D16). A changed source ends it
 * with a retryable error and no selection write. Otherwise the selection is written last
 * (`mergeHypaV3SelectionWrite`). A select-only or initial selection returns its protected tail.
 */
async function hypaV3Step(
    host: AssemblyHost,
    arg: {
        chats: OpenAIChat[];
        currentTokens: number;
        maxContextTokens: number;
        room: HypaV3Room;
        tokenizer: MemoryTokenizer;
        /** One per entry of `chats`, or null when they could not be aligned. */
        sources: (() => HypaV3EntrySource[]) | null;
        historyStart: number;
        /** The history snapshot's source generation; undefined when its entries came from different ones. */
        sourceGeneration: number | undefined;
    },
): Promise<HypaV3StepResult> {
    const memory = host.memory;
    const job = host.memoryJob;
    const { chats, currentTokens, maxContextTokens, tokenizer } = arg;
    // A missing preset is thrown without the algorithm's prefix.
    const canSummarize = getCurrentHypaV3Preset(memory).settings.summarizationModel === "subModel";

    // The task input, captured before the step changes anything.
    const input =
        job.tasks && job.input && arg.sources && arg.sourceGeneration !== undefined
            ? job.taskInput({
                  history: chats,
                  sources: arg.sources,
                  historyStart: arg.historyStart,
                  currentTokens,
                  sourceGeneration: arg.sourceGeneration,
              })
            : null;
    // Why an input job's summaries must run inside it; a task refuses such a chat (`memoryTasks.ts`).
    const blockingReason = job.tasks && !job.preview && job.input ? job.blockingReason() : null;
    const sources = arg.sources;
    const beginValidation = sources ? () => createHypaV3SourceValidator(sources(), job.readSource()) : undefined;

    const part = async <T>(run: () => Promise<T>): Promise<T> => {
        try {
            return await run();
        } catch (error) {
            rethrowHypaV3(memory, error);
        }
    };
    const failed = (error: string | undefined): HypaV3StepResult => ({
        type: "error",
        error: error ?? "[HypaV3] The memory step failed",
    });
    // With a task service the summarized-prefix cursor is looked up among history entries only (the
    // legacy lookup can match an example's missing memo for the greeting's), the response budget
    // stays reserved, as the task's preparation keeps it, and the summaries the tasks make ahead of
    // need wait until the original rules would summarize their messages; without one, as before.
    const prepareOptions: HypaV3PrepareOptions | undefined = job.tasks
        ? { responseCorrection: false, deferStored: true }
        : undefined;
    const prepare = async (room: HypaV3Room) =>
        part(() => prepareHypaV3(memory, chats, currentTokens, maxContextTokens, room, tokenizer, prepareOptions));
    /** The chat as stored now (a lease holder's read of the memory the task may have written). */
    const storedRoom = (): HypaV3Room => host.durableChat?.() ?? host.chat();

    /** A selection; an experimental embedding queue's legacy notices also report as a `selection` run. */
    const select = async (
        prepared: HypaV3Prepared,
        execution: HypaV3ExecutionResult,
        options?: HypaV3SelectOptions,
    ): Promise<HypaV3Selection> => {
        let run: AssemblyMemoryRun | null = null;
        const selectionHost: MemoryHost = {
            ...memory,
            progress: (payload) => {
                if (payload.open) {
                    run ??= job.openRun("selection", null);
                    run.update({ text: payload.subMsg });
                } else {
                    run?.close();
                    run = null;
                }
                memory.progress(payload);
            },
        };
        try {
            return await part(() =>
                selectHypaV3(selectionHost, prepared, execution, { ...options, similarityMembershipOnly: true }),
            );
        } finally {
            (run as AssemblyMemoryRun | null)?.close();
        }
    };

    const checkpoint = (write: HypaV3Checkpoint): "committed" | "skipped" => {
        let expected: string | undefined;
        host.writeMemory((stored) => {
            const merged = write.merge(stored.hypaV3Data);
            if (merged) {
                expected = JSON.stringify(merged);
            }
            return merged ? { hypaV3Data: merged } : null;
        });
        // A successful metadata op can still drop HypaV3 data when the projection owns it.
        const persisted = expected !== undefined && JSON.stringify(host.chat().hypaV3Data) === expected;
        if (!persisted) {
            console.warn(HYPAV3_WRITE_SKIPPED);
        }
        return persisted ? "committed" : "skipped";
    };
    const hooks = (
        run: AssemblyMemoryRun | null,
        extra: Pick<HypaV3ExecutionHooks, "sequential" | "shouldStop"> = {},
    ): HypaV3ExecutionHooks => ({
        progress: (done, total) => run?.update({ done, total }),
        checkpoint,
        ...(beginValidation ? { beginValidation } : {}),
        ...extra,
    });
    /** The final write: the selection and the orphan removals placed onto the value stored now. */
    const writeSelection = (
        baseline: SerializableHypaV3Data | null | undefined,
        data: SerializableHypaV3Data | undefined,
    ) => {
        if (!data) {
            return;
        }
        host.writeMemory((stored) => {
            const merged = mergeHypaV3SelectionWrite(baseline, data, stored.hypaV3Data, {
                selectionMade: data.summaries.length > 0,
            });
            if (!merged) {
                console.warn(HYPAV3_WRITE_SKIPPED);
            }
            return merged && !isDeepStrictEqual(merged, stored.hypaV3Data) ? { hypaV3Data: merged } : null;
        });
    };
    /** Whether the next sends need summaries: a lookahead plan of `prepared` with a summary request. */
    const dueFrom = async (prepared: HypaV3Prepared) =>
        input ? (await part(() => planHypaV3Summaries(prepared, { lookahead: true }))).llmCalls > 0 : false;
    const finish = async (
        prepared: HypaV3Prepared,
        execution: HypaV3ExecutionResult,
        selection: HypaV3Selection,
        protect: boolean,
        due: boolean,
    ): Promise<HypaV3StepResult> => {
        if (selection.error) {
            return failed(selection.error);
        }
        const count = protect && selection.trim ? selection.trim.protected.count : 0;
        // Preparation reads a stored `null` memo (the greeting's) as `undefined`.
        const summaries: readonly { chatMemos: Iterable<string | undefined> }[] = appliedHypaV3Summaries(
            prepared,
            execution,
        );
        const summarizedMemos = new Set<string | undefined>();
        for (const summary of summaries) {
            for (const memo of summary.chatMemos) {
                summarizedMemos.add(memo);
            }
        }
        const preparedMemos = new Set<string | undefined>();
        for (const summary of execution.data.summaries.slice(summaries.length)) {
            for (const memo of summary.chatMemos) {
                preparedMemos.add(memo);
            }
        }
        return {
            type: "done",
            chats: selection.chats,
            currentTokens: selection.currentTokens,
            protectedEntries: count > 0 ? selection.chats.slice(-count) : [],
            coverage: (selection.trim?.gap.tokens ?? 0) > 0 ? "gap" : prepared.coverageAhead ? "unknown" : "covered",
            budget: prepared.budget,
            meter: {
                summarizedMemos,
                preparedMemos,
                forecast: await part(() =>
                    forecastHypaV3(prepared, {
                        cursor: execution.cursor,
                        currentTokens: execution.currentTokens,
                        summaryCount: summaries.length,
                    }),
                ),
                // Omit the background forecast when a task would refuse this chat or its input.
                lookahead: canSummarize && input !== null && blockingReason === null && !prepared.coverageAhead,
            },
            ...(input ? { memoryTask: { input, due } } : {}),
        };
    };

    /** Select-only from the memory stored in `room`: the stored summaries, the uncovered history trimmed. */
    const selectOnly = async (room: HypaV3Room, correction?: string) => {
        const outcome = await prepare(room);
        if (!outcome.ok) {
            return { ok: false as const, error: outcome.result.error };
        }
        const prepared = job.preview
            ? { ...outcome.prepared, settings: { ...outcome.prepared.settings, enableSimilarityCorrection: false } }
            : outcome.prepared;
        const execution = emptyHypaV3Execution(prepared);
        const selection = await select(prepared, execution, {
            trimUncovered: { tooMuchToken: TOO_MUCH_TOKEN },
            ...(correction !== undefined ? { correction } : {}),
        });
        return { ok: true as const, prepared, execution, selection };
    };
    /** After a refused save (D16): select only from the memory stored now, without asking. */
    const recover = async (correction?: string): Promise<HypaV3StepResult> => {
        const result = await selectOnly(storedRoom(), correction);
        if (!result.ok) {
            return failed(result.error);
        }
        if (result.selection.error) {
            return failed(result.selection.error);
        }
        writeSelection(result.prepared.snapshot, result.selection.memory);
        return finish(result.prepared, result.execution, result.selection, true, await dueFrom(result.prepared));
    };
    /** Releases in order, each even when an earlier one throws. */
    const releaseAll = (...steps: (() => void)[]) => {
        const [first, ...rest] = steps;
        if (!first) {
            return;
        }
        try {
            first();
        } finally {
            releaseAll(...rest);
        }
    };

    /** Summarizing inside the job: today's composition, each summary saved as it is made. */
    const blocking = async (reason: MemoryBlockingReason | null): Promise<HypaV3StepResult> => {
        const lease = job.tasks ? await job.acquireWriter() : null;
        let run: AssemblyMemoryRun | null = null;
        try {
            run = job.openRun("blocking", reason);
            // A lease holder reads the memory a task wrote before the lease.
            const outcome = await prepare(lease ? storedRoom() : arg.room);
            if (!outcome.ok) {
                return failed(outcome.result.error);
            }
            const prepared = outcome.prepared;
            const plan = await part(() => planHypaV3Summaries(prepared));
            // The plan counts the full memory budget, which the summaries selected may not fill, so with
            // the response budget kept a plan that reaches the protected tail over the context runs its
            // windows and the selection trims the rest with the real card, as an initial run does.
            const trimTail = job.tasks && plan.stopReason === "cannotSummarizeFurther";
            // The experimental implementation reports a planning error before summarizing anything.
            if (plan.error !== undefined && !trimTail && prepared.implementation === "experimental") {
                return failed(plan.error);
            }
            const execution = await part(() => executeHypaV3Plan(memory, prepared, plan, hooks(run)));
            run.close();
            switch (execution.endReason) {
                case "providerFailed":
                    return failed(execution.error);
                case "sourceInvalid":
                    return failed(HYPAV3_SOURCE_CHANGED);
                case "writeSkipped":
                    return await recover();
            }
            // The standard implementation reports it after summarizing the windows before it.
            if (plan.error !== undefined && !trimTail) {
                return failed(plan.error);
            }
            const selection = await select(
                prepared,
                execution,
                trimTail ? { trimUncovered: { tooMuchToken: TOO_MUCH_TOKEN } } : undefined,
            );
            if (selection.error) {
                return failed(selection.error);
            }
            writeSelection(execution.baseline, selection.memory);
            return await finish(prepared, execution, selection, trimTail, false);
        } finally {
            releaseAll(
                () => lease?.release(),
                () => run?.close(),
            );
        }
    };

    /** The approved summarization of the gap: sequential, stoppable, then a trimmed selection. */
    const initial = async (correction: string | undefined) => {
        const lease = await job.acquireWriter();
        let run: AssemblyMemoryRun | null = null;
        let control: MemoryControl | null = null;
        try {
            run = job.openRun("initial", "gap");
            // Prepared and planned again on the memory stored now, not the gap measurement's.
            const room = storedRoom();
            const outcome = await prepare(room);
            if (!outcome.ok) {
                return failed(outcome.result.error);
            }
            const prepared = outcome.prepared;
            const plan = await part(() => planHypaV3Summaries(prepared));
            // A scan that cannot advance is an error; a plan that reaches the protected tail over the
            // context runs its windows, and the selection trims the rest.
            if (plan.stopReason === "noProgress") {
                return failed(plan.error);
            }
            control = run.registerStop();
            const stop = control;
            const execution = await part(() =>
                executeHypaV3Plan(
                    memory,
                    prepared,
                    plan,
                    hooks(run, { sequential: true, shouldStop: () => stop?.stopRequested() ?? false }),
                ),
            );
            // A stop asked during the last window still counts for the job's later steps.
            const stopped = execution.endReason === "stopped" || (stop?.stopRequested() ?? false);
            releaseAll(
                () => stop?.release(),
                () => run?.close(),
            );
            control = null;
            if (stopped) {
                job.markStopped();
            }
            switch (execution.endReason) {
                case "providerFailed":
                    return failed(execution.error);
                case "sourceInvalid":
                    return failed(HYPAV3_SOURCE_CHANGED);
                case "writeSkipped":
                    return await recover(correction);
            }
            const selection = await select(prepared, execution, {
                trimUncovered: { tooMuchToken: TOO_MUCH_TOKEN },
                ...(correction !== undefined ? { correction } : {}),
            });
            if (selection.error) {
                return failed(selection.error);
            }
            writeSelection(execution.baseline, selection.memory);
            let due = stopped;
            if (!due && input) {
                // Planned again on what the run saved: an ordinary plan can end above the lookahead line.
                const after = await prepare({ ...room, hypaV3Data: execution.baseline ?? undefined });
                due = after.ok ? await dueFrom(after.prepared) : false;
            }
            return await finish(prepared, execution, selection, true, due);
        } finally {
            releaseAll(
                () => control?.release(),
                () => lease.release(),
                () => run?.close(),
            );
        }
    };

    /** Stored summaries only; the gap question for an input job. */
    const selectOnlyStep = async (): Promise<HypaV3StepResult> => {
        const result = await selectOnly(arg.room);
        if (!result.ok) {
            return failed(result.error);
        }
        const { prepared, execution, selection } = result;
        if (selection.error) {
            return failed(selection.error);
        }
        const gap = selection.trim?.gap;
        if (canSummarize && job.input && gap && gap.tokens > prepared.settings.gapConfirmTokens) {
            const planned = await part(() => planHypaV3Summaries(prepared));
            const choice = await job.confirmGap({ gapTokens: gap.tokens, plannedCalls: planned.llmCalls });
            memory.fence();
            if (choice === "generate") {
                return initial(selection.correction);
            }
        }
        writeSelection(prepared.snapshot, selection.memory);
        return finish(prepared, execution, selection, true, await dueFrom(prepared));
    };

    if (!job.tasks) {
        return blocking(null);
    }
    return blockingReason ? blocking(blockingReason) : selectOnlyStep();
}

/**
 * Whether the preset's own prompt template is in effect and declares an explicit `dynamic` slot
 * (utility-bot override templates never use the preset's dynamic slot).
 */
export function effectiveTemplateHasDynamicSlot(
    db: Pick<Database, "promptTemplate" | "promptSettings">,
    char: { utilityBot?: boolean } | null | undefined,
): boolean {
    const usingPromptTemplate = !!db.promptTemplate;
    const utilityBotTemplate = Boolean(char?.utilityBot && !(usingPromptTemplate && db.promptSettings?.utilOverride));
    return usingPromptTemplate && !utilityBotTemplate && hasDynamicSlot(db.promptTemplate);
}

/**
 * Checks whether the effective prompt template's `dynamic` slot disagrees with `db.preferDynamicSlot`
 * when Structured Memory or Lorebook prompt caching is configured (unless opted out or overridden by
 * a utility-bot template). Shared by pre-mutation job admission (`runner.ts`) and `assemblePrompt`.
 */
export function checkServerDynamicSlotMismatch(arg: {
    db: Pick<Database, "preferDynamicSlot" | "promptTemplate" | "promptSettings"> & ChatMemorySettings;
    char: { utilityBot?: boolean; type?: "character" | "group"; supaMemory?: boolean } | null | undefined;
    owner?: { supaMemory?: boolean; type?: "character" | "group" } | null | undefined;
    chat: Chat | null | undefined;
    memoryTrimEnabled?: boolean;
    usesDynamicContent?: boolean;
    presetName?: string;
}): { type: "alert"; error: string; code: GenerationErrorCode } | null {
    const usingPromptTemplate = !!arg.db.promptTemplate;
    const utilityBotTemplate = Boolean(
        arg.char?.utilityBot && !(usingPromptTemplate && arg.db.promptSettings?.utilOverride),
    );
    if (utilityBotTemplate) return null;
    const loreCacheConfigured =
        arg.db.promptSettings?.loreCacheMode === "split" || arg.db.promptSettings?.loreCacheMode === "snapshot";
    let usesDynamicContent = arg.usesDynamicContent;
    if (usesDynamicContent === undefined) {
        const memoryAlgorithm = arg.chat ? chatMemoryAlgorithm(arg.chat) : "none";
        const memoryOwner = arg.owner ?? arg.char;
        const structuredActive =
            memoryAlgorithm === STRUCTURED_MEMORY_ALGORITHM &&
            ((arg.chat && memoryOwner ? chatMemoryEnabled(arg.chat, memoryOwner, arg.db) : false) ||
                arg.memoryTrimEnabled === true);
        usesDynamicContent = structuredActive || loreCacheConfigured;
    }
    const mismatch = checkDynamicSlotPreference({
        preferDynamicSlot: arg.db.preferDynamicSlot !== false,
        promptTemplate: usingPromptTemplate ? arg.db.promptTemplate : null,
        ignoreDynamicSlotPreference: arg.db.promptSettings?.ignoreDynamicSlotPreference,
        usesDynamicContent,
    });
    if (!mismatch) return null;
    const subject = arg.presetName ? `The prompt preset "${arg.presetName}"` : "This prompt preset";
    return {
        type: "alert",
        code: "dynamicSlotPreferenceMismatch",
        error:
            mismatch === "missing"
                ? `${subject} has no Dynamic Content item, which conflicts with the 'Prefer Dynamic Content slot' setting. Add a Dynamic Content item to the prompt template or opt out in Prompt Settings.`
                : `${subject} has a Dynamic Content item, which conflicts with the 'Prefer Dynamic Content slot' setting being turned off. Remove the Dynamic Content item or opt out in Prompt Settings.`,
    };
}

/**
 * Assembles each speaker's round after `server/src/prompt/runner.ts` locks a continued message.
 * When input processing applies, it runs on the admitted preset before the picked presetChain is applied.
 */
export async function assemblePrompt(host: AssemblyHost, input: AssembleInput): Promise<AssembledPrompt> {
    const { db, owner: nowChatroom, speaker: currentChar, chatRef: chatTarget, tokenizer } = host;
    const parse = host.parse;
    const charactersById = new Map<string | undefined, Pick<character, "name">>();
    const findCharacterbyIdwithCache = (id: string | undefined) => {
        const cached = charactersById.get(id);
        if (cached) return cached;
        const found = host.findCharacter(id);
        charactersById.set(id, found);
        return found;
    };

    let promptInfo: MessagePresetInfo = {};
    if (db.promptInfoInsideChat) {
        const initialPresetNameForPromptInfo = db.botPresets[db.botPresetsId]?.name ?? "";
        const definitions = toggleDefinitionsText(
            db.customPromptTemplateToggle,
            host.moduleToggles(),
            nowChatroom.customModuleToggle,
        );
        const chatVariables = host.chat().GLGlobalVariables;
        const initialPromptTogglesForPromptInfo = valueToggles(parseToggleSyntax(definitions)).flatMap((toggle) => {
            const raw = resolveGlobalChatVar(
                toggleStorageKey(toggle.key),
                chatVariables,
                db.globalChatVariables,
                definitions,
            );
            if (toggle.type === "select") {
                return [{ key: toggle.value, value: toggle.options[raw as unknown as number] }];
            }
            if (toggle.type === "text" || toggle.type === "textarea") {
                return [{ key: toggle.value, value: raw }];
            }
            if (raw === "1") {
                return [{ key: toggle.value, value: "ON" }];
            }
            return [];
        });
        promptInfo = {
            promptName: initialPresetNameForPromptInfo,
            promptToggles: initialPromptTogglesForPromptInfo,
        };
    }

    const chatAdditonalTokens = input.chatAdditonalTokens;
    host.runCurrentChatFunction();
    let currentChat = host.chat();
    // The source generation of the snapshot the history is built from (a memory task's input).
    let currentChatGeneration = host.memoryJob.sourceGeneration();
    const maxContextTokens = db.maxContext;

    const stage1Start = Date.now();
    const unformated = {
        main: [] as OpenAIChat[],
        jailbreak: [] as OpenAIChat[],
        chats: [] as OpenAIChat[],
        lorebook: [] as OpenAIChat[],
        globalNote: [] as OpenAIChat[],
        authorNote: [] as OpenAIChat[],
        lastChat: [] as OpenAIChat[],
        description: [] as OpenAIChat[],
        postEverything: [] as OpenAIChat[],
        personaPrompt: [] as OpenAIChat[],
    };

    let promptTemplate: PromptItem[] | null | undefined = db.promptTemplate
        ? clone(db.promptTemplate)
        : db.promptTemplate;
    const usingPromptTemplate = !!promptTemplate;
    if (promptTemplate) {
        let hasPostEverything = false;
        for (const card of promptTemplate) {
            if (card.type === "postEverything") {
                hasPostEverything = true;
                break;
            }
        }
        if (!hasPostEverything) {
            promptTemplate.push({ type: "postEverything" });
        }
    }
    // Whether the preset's own template is the one in effect. Lore placement is decided for that
    // template only, never for the utility-bot one below.
    let presetTemplateInEffect = usingPromptTemplate;
    const utilityBotTemplate = currentChar.utilityBot && !(usingPromptTemplate && db.promptSettings.utilOverride);
    if (utilityBotTemplate) {
        presetTemplateInEffect = false;
        promptTemplate = [
            { type: "plain", text: "", role: "system", type2: "main" },
            { type: "description" },
            { type: "lorebook" },
            { type: "chat", rangeStart: 0, rangeEnd: "end" },
            { type: "plain", text: "", role: "system", type2: "globalNote" },
            { type: "postEverything" },
        ];
    }
    const templateHasDynamicSlot = effectiveTemplateHasDynamicSlot(db, currentChar);
    const loreCacheConfigured =
        db.promptSettings?.loreCacheMode === "split" || db.promptSettings?.loreCacheMode === "snapshot";
    const dynamicSlotMismatchAlert = (
        usesDynamicContent: boolean,
    ): { type: "alert"; error: string; code: GenerationErrorCode } | null =>
        checkServerDynamicSlotMismatch({ db, char: currentChar, chat: currentChat, usesDynamicContent });
    const earlyDynamicMismatch = checkServerDynamicSlotMismatch({
        db,
        char: currentChar,
        owner: nowChatroom,
        chat: currentChat,
        memoryTrimEnabled: host.memoryTrim.enabled(),
    });
    if (earlyDynamicMismatch) {
        return earlyDynamicMismatch;
    }

    if (!currentChar.utilityBot && !promptTemplate) {
        const mainp = currentChar.systemPrompt?.replaceAll("{{original}}", db.mainPrompt) || db.mainPrompt;

        function formatPrompt(data: string) {
            if (!data.startsWith("@@")) {
                data = "@@system\n" + data;
            }
            const parts = data.split(/@@@?(user|assistant|system)\n/);
            const chatObjects: OpenAIChat[] = [];
            for (let i = 1; i < parts.length; i += 2) {
                const role = parts[i] as "user" | "assistant" | "system";
                const content = parts[i + 1]?.trim() || "";
                chatObjects.push({ role, content });
            }
            return chatObjects;
        }

        unformated.main.push(
            ...formatPrompt(
                parse(mainp + (db.additionalPrompt === "" || !db.promptPreprocess ? "" : `\n${db.additionalPrompt}`), {
                    chatRef: chatTarget,
                    chara: currentChar,
                }),
            ),
        );
        if (db.jailbreakToggle) {
            unformated.jailbreak.push(
                ...formatPrompt(parse(db.jailbreak, { chatRef: chatTarget, chara: currentChar })),
            );
        }
        unformated.globalNote.push(
            ...formatPrompt(
                parse(currentChar.replaceGlobalNote?.replaceAll("{{original}}", db.globalNote) || db.globalNote, {
                    chatRef: chatTarget,
                    chara: currentChar,
                }),
            ),
        );
    }

    let baseDescriptionPrompt: OpenAIChat | null = null;
    const beforeDescriptionPrompts: OpenAIChat[] = [];
    const afterDescriptionPrompts: OpenAIChat[] = [];

    if (currentChat.note) {
        unformated.authorNote.push({
            role: "system",
            content: parse(currentChat.note, { chatRef: chatTarget, chara: currentChar }),
        });
    } else if (getAuthorNoteDefaultText(db) !== "") {
        unformated.authorNote.push({
            role: "system",
            content: parse(getAuthorNoteDefaultText(db), { chatRef: chatTarget, chara: currentChar }),
        });
    }

    if (db.chainOfThought && !(usingPromptTemplate && db.promptSettings.customChainOfThought)) {
        unformated.postEverything.push({
            role: "system",
            content: `<instruction> - before respond everything, Think step by step as a ai assistant how would you respond inside <Thoughts> xml tag. this must be less than 5 paragraphs.</instruction>`,
        });
    }

    {
        let description = parse((db.promptPreprocess ? db.descriptionPrefix : "") + currentChar.desc, {
            chatRef: chatTarget,
            chara: currentChar,
        });
        const additionalInfo = await additionalInformations(host, currentChar, currentChat);

        if (additionalInfo) {
            description += "\n\n" + parse(additionalInfo, { chatRef: chatTarget, chara: currentChar });
        }

        if (currentChar.personality) {
            description += parse("\n\nDescription of {{char}}: " + currentChar.personality, {
                chatRef: chatTarget,
                chara: currentChar,
            });
        }
        if (currentChar.scenario) {
            description += parse("\n\nCircumstances and context of the dialogue: " + currentChar.scenario, {
                chatRef: chatTarget,
                chara: currentChar,
            });
        }
        baseDescriptionPrompt = { role: "system", content: description };
        unformated.description.push(baseDescriptionPrompt);
    }

    const lorepmt = await (input.stopOverLoreBudget === true
        ? host.activateLore({ stopOverBudget: true })
        : host.activateLore());
    host.fence();
    if (lorepmt.stopped) {
        // Before history, captions, the start trigger, memory, the tool listing, and the recount.
        const lore = loreBudgetStop(lorepmt.budget);
        return { type: "alert", error: loreBudgetStopText(lore), code: "loreOverBudget", lore };
    }

    const positionRegex = /{{position::(.+?)}}/g;
    const replaceposition = (text: string, placed?: LoreActive[]): { text: string; replaced: boolean } => {
        let replaced = false;
        const result = text.replace(positionRegex, (match, p1) => {
            replaced = true;
            const posMatch = "pt_" + p1;
            const matchingPrompts: string[] = [];
            for (const v of lorepmt.actives) {
                if (v.pos === posMatch) {
                    matchingPrompts.push(v.prompt);
                    placed?.push(v);
                }
            }
            return matchingPrompts.join("\n");
        });
        return { text: result, replaced };
    };
    /** `placed` takes each active whose text was put in, once for each place. */
    const resolvePosition = (text: string, placed?: LoreActive[], maxDepth: number = 5) => {
        let result = text;
        for (let i = 0; i < maxDepth; i++) {
            const r = replaceposition(result, placed);
            result = r.text;
            if (!r.replaced) break;
        }
        result = result.replace(positionRegex, "");
        return result;
    };
    /** Renders an entry for the lorebook card or the dynamic section, which must know what its macros took. */
    const renderLore = (text: string): { content: string; taken: LoreDynamicTaken } => {
        const placed: LoreActive[] = [];
        let lorebook = false;
        const content = parse(resolvePosition(text, placed), {
            chatRef: chatTarget,
            chara: currentChar,
            noteLorebook: () => {
                lorebook = true;
            },
        });
        return { content, taken: { placed, lorebook } };
    };

    // Injected lore is counted with its destination by positionParser in both template passes.
    // Only standalone lore belongs in this bucket; charging injected text here would count it twice.
    const normalActives = lorepmt.actives.filter((v) => v.pos === "" && v.inject === null);
    const loreTaken: LoreDynamicTaken[] = [];
    for (const lorebook of normalActives) {
        const { content, taken } = renderLore(lorebook.prompt);
        unformated.lorebook.push({ role: lorebook.role, content });
        loreTaken.push(taken);
    }
    /**
     * With `promptSettings.loreCacheMode` in effect: where the card-bound entries go, and their counts
     * from the first template pass. Null when the setting is off or does not apply.
     */
    let lorePlaced: LorePlaced | null = null;
    // `promptSettings` belongs to the template, so it is read only with the preset's template in effect.
    const lorePlacement = presetTemplateInEffect
        ? loreCachePlacement(db.promptSettings.loreCacheMode, db.promptTemplate)
        : null;
    // The texts rendered above are reused: each render spends the job's CBS allowance, so no active
    // entry is parsed twice.
    if (lorePlacement === "split") {
        const { card, moved, tail } = splitLore(normalActives, unformated.lorebook);
        lorePlaced = {
            mode: "split",
            full: unformated.lorebook,
            card,
            retained: [],
            moved,
            tail,
            cardTokens: 0,
            retainedTokens: 0,
            tailTokens: 0,
        };
        unformated.lorebook = card;
    } else if (lorePlacement === "snapshot") {
        const identities = loreEntryIdentities(lorepmt.scanned);
        const entries = loreCardEntries(normalActives, unformated.lorebook, identities);
        const activeEntries = new Set(lorepmt.actives.map((active) => active.entry));
        /** The scanned entries that are off on this send, by identity. */
        const inactive = new Map<string, LoreScanned>();
        identities.forEach((identity, index) => {
            if (!activeEntries.has(index)) {
                inactive.set(identity, lorepmt.scanned[index]);
            }
        });
        const previous = host.lorePlacement?.previous;
        const { reasons, retained } = loreSnapshotReasons({
            previous,
            now: host.lorePlacement?.now ?? Date.now(),
            ttlMs: host.lorePlacement?.ttlMs ?? DEFAULT_LORE_CACHE_TTL_MS,
            entries,
            inactive,
            budget: lorepmt.budget,
        });
        // A slot whose entry is off is rendered again from the entry's content on every send it can be
        // sent, so it never carries an old persona name, toggle or variable. Once the card is rebuilt
        // anyway those slots are dropped, and no CBS time is spent on them. A CBS error ends the send
        // as one in an active entry does.
        const renderedRetained = new Map<string, OpenAIChat>();
        if (reasons.size === 0) {
            for (const slot of retained) {
                const chat: OpenAIChat = {
                    role: "system",
                    content: parse(resolvePosition(inactive.get(slot.entry)!.text), {
                        chatRef: chatTarget,
                        chara: currentChar,
                    }),
                };
                if (loreTextHash(chat.content) === slot.text) {
                    renderedRetained.set(slot.entry, chat);
                } else {
                    reasons.add("entryChanged");
                    break;
                }
            }
        }
        const placed = composeLoreSnapshot({ previous, reasons, entries, retained: renderedRetained });
        lorePlaced = {
            mode: "snapshot",
            full: unformated.lorebook,
            card: placed.card,
            retained: placed.retained,
            moved: placed.moved,
            tail: placed.tail,
            cardTokens: 0,
            retainedTokens: 0,
            tailTokens: 0,
            snapshot: { previous, reasons, entries, renderedRetained, next: placed.next, prefix: null },
        };
        unformated.lorebook = placed.card;
    }

    const dynamicOptions = templateHasDynamicSlot ? host.dynamicSection : undefined;
    const noLore: OpenAIChat[] = [];
    let dynamicLore: { moved: OpenAIChat[]; selection: LoreDynamicSelection } | undefined;
    /** The lorebook's entries for the dynamic section, read again only once other entries leave the card. */
    const dynamicLoreSelection = (): LoreDynamicSelection => {
        const moved = lorePlaced?.moved ?? noLore;
        if (dynamicLore?.moved !== moved) {
            dynamicLore = {
                moved,
                selection: loreDynamicSelection({
                    applies: lorePlacement !== null,
                    scanned: lorepmt.scanned,
                    skipped: lorepmt.skipped,
                    actives: lorepmt.actives,
                    placed: normalActives,
                    rendered: lorePlaced?.full ?? noLore,
                    moved,
                    taken: loreTaken,
                }),
            };
        }
        return dynamicLore.selection;
    };
    /**
     * The entries the section keeps while they are off, rendered again on every send like the slots of a
     * snapshot's card, by section key. A requested compaction drops them, so it renders none.
     */
    const keptLore = new Map<string, string>();
    const keptLoreTaken = new Map<string, LoreDynamicTaken>();
    const keptLoreChanged = new Map<string, string>();
    if (dynamicOptions?.committed && !dynamicOptions.compact) {
        const kept = retainedLoreDynamicItems(dynamicOptions.committed, dynamicLoreSelection());
        if (kept.length > 0) {
            const keys = loreDynamicKeys(lorepmt.scanned);
            for (const item of kept) {
                const text = retainedLoreSourceText(item, lorepmt.scanned, keys);
                if (text === undefined) continue;
                const { content, taken } = renderLore(text);
                keptLore.set(item.key, content);
                keptLoreTaken.set(item.key, taken);
                const trimmed = content.trim();
                if (trimmed !== "" && trimmed !== item.text) {
                    keptLoreChanged.set(item.key, trimmed);
                }
            }
        }
    }

    const descActives = lorepmt.actives.filter(
        (v) => v.pos === "after_desc" || v.pos === "before_desc" || v.pos === "personality" || v.pos === "scenario",
    );
    for (const lorebook of descActives) {
        const c: OpenAIChat = {
            role: lorebook.role,
            content: parse(resolvePosition(lorebook.prompt), { chatRef: chatTarget, chara: currentChar }),
        };
        if (lorebook.pos === "before_desc") {
            beforeDescriptionPrompts.unshift(c);
            unformated.description.unshift(c);
        } else {
            afterDescriptionPrompts.push(c);
            unformated.description.push(c);
        }
    }

    if (db.personaPrompt) {
        unformated.personaPrompt.push({
            role: "system",
            content: parse(host.personaPrompt(), { chatRef: chatTarget, chara: currentChar }),
        });
    }

    if (currentChar.inlayViewScreen) {
        // A pinned character version can lack these fields.
        const defaults = inlayScreenGenData(currentChar.viewScreen, currentChar.inlayViewScreen);
        if (currentChar.viewScreen === "emotion") {
            unformated.postEverything.push({
                role: "system",
                content: (currentChar.newGenData?.emotionInstructions ?? defaults.emotionInstructions).replaceAll(
                    "{{slot}}",
                    (currentChar.emotionImages ?? []).map((v) => v[0]).join(", "),
                ),
            });
        }
        if (currentChar.viewScreen === "imggen") {
            unformated.postEverything.push({
                role: "system",
                content: currentChar.newGenData?.instructions ?? defaults.instructions,
            });
        }
    }

    const postEverythingLorebooks = lorepmt.actives.filter(
        (v) => v.pos === "depth" && v.depth === 0 && v.role !== "assistant",
    );
    for (const lorebook of postEverythingLorebooks) {
        unformated.postEverything.push({
            role: lorebook.role,
            content: parse(resolvePosition(lorebook.prompt), { chatRef: chatTarget, chara: currentChar }),
        });
    }

    // Since assistant needs to be prefill, we need to add assistant lorebooks after user/system lorebooks
    const postEverythingAssistantLorebooks = lorepmt.actives.filter(
        (v) => v.pos === "depth" && v.depth === 0 && v.role === "assistant",
    );
    const injectionLorebooks = lorepmt.actives.filter((v) => v.inject && !v.inject.lore);
    const injectionLorePosSet = new Set<string>();
    for (const lorebook of injectionLorebooks) {
        injectionLorePosSet.add(lorebook.inject!.location);
    }
    for (const lorebook of postEverythingAssistantLorebooks) {
        unformated.postEverything.push({
            role: lorebook.role,
            content: parse(resolvePosition(lorebook.prompt), { chatRef: chatTarget, chara: currentChar }),
        });
    }

    let currentTokens = db.maxResponse;
    let supaMemoryCardUsed = false;
    // for unexpected error
    currentTokens += 50;

    const positionParser = (text: string, loc: string) => {
        if (injectionLorePosSet.has(loc)) {
            const matchings = injectionLorebooks.filter((v) => v.inject!.location === loc);
            for (const lore of matchings) {
                switch (lore.inject!.operation) {
                    case "append": {
                        text += " " + lore.prompt;
                        break;
                    }
                    case "prepend": {
                        text = lore.prompt + " " + text;
                        break;
                    }
                    case "replace": {
                        text = text.replace(lore.inject!.param, () => lore.prompt);
                        break;
                    }
                }
            }
        }
        return resolvePosition(text);
    };

    let hasCachePoint = false;
    const convertPromptRole = { system: "system", user: "user", bot: "assistant" } as const;

    function applyPromptBlockRole(chats: OpenAIChat[], role?: "user" | "bot" | "system") {
        if (!role) {
            return;
        }
        for (const chat of chats) {
            chat.role = convertPromptRole[role];
        }
    }

    function getDescriptionPrompts(role?: "user" | "bot" | "system") {
        const pmt = [
            ...clone(beforeDescriptionPrompts),
            ...(baseDescriptionPrompt ? [clone(baseDescriptionPrompt)] : []),
            ...clone(afterDescriptionPrompts),
        ];
        if (baseDescriptionPrompt) {
            applyPromptBlockRole([pmt[beforeDescriptionPrompts.length]], role);
        }
        return pmt;
    }

    const chatRange = (card: { rangeStart: number; rangeEnd: number | "end" }) => {
        let start = card.rangeStart;
        let end = card.rangeEnd === "end" ? unformated.chats.length : card.rangeEnd;
        if (start === -1000) {
            start = 0;
            end = unformated.chats.length;
        }
        if (start < 0) {
            start = unformated.chats.length + start;
            if (start < 0) {
                start = 0;
            }
        }
        if (end < 0) {
            end = unformated.chats.length + end;
            if (end < 0) {
                end = 0;
            }
        }
        return { start, end };
    };

    /** The `plain`/`jailbreak`/`cot` card's prompt (both template passes build it the same way). */
    const plainCardPrompt = (card: PromptItemPlain): OpenAIChat => {
        const posType = card.type === "plain" ? card.type2 : card.type;
        let content = positionParser(card.text, posType);
        if (card.type2 === "globalNote") {
            if (currentChar.replaceGlobalNote) {
                content = positionParser(currentChar.replaceGlobalNote, posType).replaceAll("{{original}}", content);
            }
            if (currentChar.prebuiltAssetCommand && !card.text.includes("{{//@customimageinstruction}}")) {
                content += PREBUILT_ASSET_COMMAND;
            }
            content = parse(content, { chatRef: chatTarget, chara: currentChar, role: card.role });
        } else if (card.type2 === "main") {
            content = parse(content, { chatRef: chatTarget, chara: currentChar, role: card.role });
        } else {
            content = parse(content, { chatRef: chatTarget, chara: currentChar, role: card.role });
        }
        return { role: convertPromptRole[card.role], content };
    };

    const chatTokenCache = new Map<string, Promise<number>>();
    const tokenizeChat = async (chat: OpenAIChat) => {
        // Counts use content, name and multimodal type/dimensions; thoughts are not requested here.
        const key = JSON.stringify([
            chat.role,
            chat.content,
            chat.name,
            chat.multimodals?.map(({ type, width, height }) => [type, width, height]),
        ]);
        let counted = chatTokenCache.get(key);
        if (!counted) {
            counted = tokenizer.tokenizeChat(chat).catch((error) => {
                chatTokenCache.delete(key);
                throw error;
            });
            chatTokenCache.set(key, counted);
        }
        const tokens = await counted;
        host.fence();
        return tokens;
    };

    // The context report's ledger: the tokens of each section where assembly counts them, and the
    // source of each history-side entry (by identity; `systemizeChat` changes entries in place).
    const sectionTokens = new Map<ContextSectionKind, number>();
    const addSection = (kind: ContextSectionKind, tokens: number) => {
        sectionTokens.set(kind, (sectionTokens.get(kind) ?? 0) + tokens);
    };
    const sourceOf = new Map<OpenAIChat, ContextSource>();
    const messageSourceById = new Map<string, ContextSource>();
    /** The greeting and the stored messages, in order. */
    const historySources: ContextSource[] = [];
    /** The memory step's entries (and their copies in the `memory` card). */
    const memoryEntries = new Set<OpenAIChat>();
    /** Prefix memory entries carrying stable (`longTerm`) items eligible for a dedicated cache point. */
    const prefixMemoryEntries = new Set<OpenAIChat>();
    /** Long-term prefix memory entries (`RULE_HEADER` + `longTerm`) kept distinct from dynamic tiers for cache boundaries. */
    const longTermMemoryEntries = new Set<OpenAIChat>();
    /** Mid-term memory entries placed at the start of the template's `dynamic` slot. */
    const midTermMemoryEntries = new Set<OpenAIChat>();
    /** Dynamic/volatile memory entries placed at the end of the template's `dynamic` slot. */
    const volatileMemoryEntries = new Set<OpenAIChat>();
    /** Prompt entries placed ahead of the template's first `dynamic` card prior to volatile splicing. */
    const preDynamicEntries = new Set<OpenAIChat>();
    /**
     * What each prompt entry carries, by identity, once a merge made it (`pushPrompts` merges into a
     * copy of the previous entry, since a later chat range can push that same object again).
     */
    const mergedProvenance = new Map<OpenAIChat, EntryProvenance>();
    const entrySections = new Map<OpenAIChat, PromptSection>();
    const provenanceOf = (chat: OpenAIChat): EntryProvenance | null => {
        const merged = mergedProvenance.get(chat);
        if (merged) {
            return merged;
        }
        const source = sourceOf.get(chat);
        if (source) {
            return { sources: [source], memory: false, untraced: false };
        }
        return memoryEntries.has(chat) ? { sources: [], memory: true, untraced: false } : null;
    };

    if (promptTemplate) {
        const template = promptTemplate;
        async function tokenizeChatArray(chats: OpenAIChat[]) {
            let sum = 0;
            for (const chat of chats) {
                const tokens = await tokenizeChat(chat);
                currentTokens += tokens;
                sum += tokens;
            }
            return sum;
        }
        for (const card of template) {
            switch (card.type) {
                case "persona": {
                    const pmt = clone(unformated.personaPrompt);
                    applyPromptBlockRole(pmt, card.role2);
                    if (card.innerFormat && pmt.length > 0) {
                        for (let i = 0; i < pmt.length; i++) {
                            pmt[i].content = parse(positionParser(card.innerFormat, card.type), {
                                chatRef: chatTarget,
                                chara: currentChar,
                            }).replace("{{slot}}", pmt[i].content);
                        }
                    }
                    addSection("persona", await tokenizeChatArray(pmt));
                    break;
                }
                case "description": {
                    const pmt = getDescriptionPrompts(card.role2);
                    if (card.innerFormat && pmt.length > 0) {
                        for (let i = 0; i < pmt.length; i++) {
                            pmt[i].content = parse(positionParser(card.innerFormat, card.type), {
                                chatRef: chatTarget,
                                chara: currentChar,
                            }).replace("{{slot}}", pmt[i].content);
                        }
                    }
                    addSection("description", await tokenizeChatArray(pmt));
                    break;
                }
                case "authornote": {
                    const pmt = clone(unformated.authorNote);
                    applyPromptBlockRole(pmt, card.role2);
                    if (card.innerFormat && pmt.length > 0) {
                        for (let i = 0; i < pmt.length; i++) {
                            pmt[i].content = parse(positionParser(card.innerFormat, card.type), {
                                chatRef: chatTarget,
                                chara: currentChar,
                            }).replace("{{slot}}", pmt[i].content || card.defaultText || "");
                        }
                    }
                    addSection("authornote", await tokenizeChatArray(pmt));
                    break;
                }
                case "lorebook": {
                    const cardTokens = await tokenizeChatArray(unformated.lorebook);
                    addSection("lorebook", cardTokens);
                    if (lorePlaced) {
                        // The tail is counted here, wrapper included, so history trimming leaves room for it.
                        lorePlaced.cardTokens = cardTokens;
                        lorePlaced.tailTokens = lorePlaced.tail ? await tokenizeChatArray([lorePlaced.tail]) : 0;
                        addSection("lorebook", lorePlaced.tailTokens);
                        // Part of `cardTokens`, so it adds nothing to the running total.
                        for (const chat of lorePlaced.retained) {
                            lorePlaced.retainedTokens += await tokenizeChat(chat);
                        }
                    }
                    break;
                }
                case "postEverything": {
                    addSection("postEverything", await tokenizeChatArray(unformated.postEverything));
                    if (usingPromptTemplate && db.promptSettings.postEndInnerFormat) {
                        addSection(
                            "postEverything",
                            await tokenizeChatArray([
                                { role: "system", content: db.promptSettings.postEndInnerFormat },
                            ]),
                        );
                    }
                    break;
                }
                case "plain":
                case "jailbreak":
                case "cot": {
                    if (!db.jailbreakToggle && card.type === "jailbreak") {
                        continue;
                    }
                    if (!db.chainOfThought && card.type === "cot") {
                        continue;
                    }
                    addSection(plainCardSection(card), await tokenizeChatArray([plainCardPrompt(card)]));
                    break;
                }
                case "chatML": {
                    const prompts = parseChatML(card.text, (text) => parse(text));
                    if (prompts) {
                        addSection("chatML", await tokenizeChatArray(prompts));
                    }
                    break;
                }
                case "chat": {
                    // History is counted as it is built below; no entries exist in this pass.
                    break;
                }
                case "memory": {
                    supaMemoryCardUsed = true;
                    break;
                }
                case "cache": {
                    hasCachePoint = true;
                    break;
                }
                case "dynamic": {
                    // Its text is counted where it is made: the tail with the `lorebook` card, volatile
                    // memory by the memory step, and what a section costs beyond them once it is planned.
                    break;
                }
            }
        }
    } else {
        for (const key in unformated) {
            const chats = unformated[key as keyof typeof unformated] as OpenAIChat[];
            let sum = 0;
            for (const chat of chats) {
                const tokens = await tokenizeChat(chat);
                currentTokens += tokens;
                sum += tokens;
            }
            // The history keys are still empty here.
            const kind = LEGACY_SECTIONS[key];
            if (kind) {
                addSection(kind, sum);
            }
        }
    }

    const examples = exampleMessage(currentChar, parse);
    for (const example of examples) {
        const tokens = await tokenizeChat(example);
        currentTokens += tokens;
        sourceOf.set(example, { kind: "example", tokens, user: false });
    }

    let chats: OpenAIChat[] = examples;

    // The new-chat marker is not counted here (the trim loop still subtracts it when it drops it).
    let marker: OpenAIChat | null = null;
    if (!db.aiModel.startsWith("novelai") && !db?.promptSettings?.trimStartNewChat) {
        marker = { role: "system", content: NEW_CHAT_MARKER, memo: "NewChat" };
        sourceOf.set(marker, { kind: "marker", tokens: 0, user: false });
        chats.push(marker);
    }
    // Where the chat history (the greeting, then the stored messages) starts; the example dialogue and
    // the new-chat marker before it are not history the trim question protects.
    const historyStart = chats.length;

    let msReseted = false;
    const makeMs = (currentChat: Chat) => {
        const eligible = eligibleHistory(currentChat.message);
        msReseted = eligible.reset;
        return eligible.messages;
    };

    let ms: Message[] = makeMs(currentChat);
    /** The greeting entry's source: the stored greeting text and `fmIndex`, from the snapshot of its generation. */
    let greetingSource: { fmIndex: Chat["fmIndex"]; text: string; generation: number | undefined } | null = null;

    let structuredGreeting: MemoryGreetingSource | null = null;
    if (!msReseted && !currentChat.firstMessageDisabled) {
        structuredGreeting = writerGreeting(nowChatroom, currentChat)?.source ?? null;
        const firstMsg = greetingText(nowChatroom, currentChat.fmIndex);
        greetingSource = { fmIndex: currentChat.fmIndex, text: firstMsg ?? "", generation: currentChatGeneration };
        const chat: OpenAIChat = {
            role: "assistant",
            content: (
                await host.scripts.process(
                    nowChatroom,
                    parse(firstMsg, { chatRef: chatTarget, chara: currentChar }),
                    "editprocess",
                    -1,
                    {},
                )
            ).data,
        };
        host.fence();
        if (usingPromptTemplate && db.promptSettings.sendName) {
            chat.content = `${currentChar.name}: ${chat.content}`;
            chat.attr = ["nameAdded"];
        }
        chats.push(chat);
        const tokens = await tokenizeChat(chat);
        currentTokens += tokens;
        const source: ContextSource = { kind: "greeting", tokens, user: false, ...emptySource(chat) };
        sourceOf.set(chat, source);
        historySources.push(source);
    }

    const triggerResult = await host.runStartTrigger();
    host.fence();
    if (triggerResult) {
        const stored = host.chat();
        currentChatGeneration = stored ? host.memoryJob.sourceGeneration() : undefined;
        currentChat = stored ?? triggerResult.chat;
        ms = makeMs(currentChat);
        currentTokens += triggerResult.tokens;
        addSection("triggers", triggerResult.tokens);
        if (triggerResult.stopSending) {
            return { type: "stopped" };
        }
    }
    // The history this send reads, as the tab will compare it: without the message a continue extends.
    const assembledDigest = historyDigest(
        input.continueMessageId !== undefined
            ? currentChat.message.filter((message) => message.chatId !== input.continueMessageId)
            : currentChat.message,
    );

    const modelinfo = host.getModelInfo(db.aiModel);
    // Script indexes describe the source snapshot, including disabled rows, rather than prompt ordinals.
    const durableMessages = (host.durableChat?.() ?? currentChat).message;
    const sourceIndexes = new Map(durableMessages.map((message, index) => [message.chatId, index]));
    let index = 0;
    for (const msg of ms) {
        let formatedChat = (
            await host.scripts.process(
                nowChatroom,
                parse(msg.data, { chatRef: chatTarget, chara: currentChar, role: msg.role }),
                "editprocess",
                msg.chatId ? (sourceIndexes.get(msg.chatId) ?? -1) : durableMessages.indexOf(msg),
                { chatRole: msg.role },
                msg.chatId ? { messageId: msg.chatId, text: msg.data } : undefined,
            )
        ).data;
        host.fence();
        const inlays: string[] = [];
        formatedChat = formatedChat.replace(
            /{{(inlay|inlayed|inlayeddata)::(.+?)}}/g,
            (match: string, p1: string, p2: string) => {
                if (msg.role !== "char" || p1 === "inlayeddata") {
                    inlays.push(p2);
                }
                return "";
            },
        );

        const multimodal: MultiModal[] = [];
        if (inlays.length > 0) {
            for (const inlay of inlays) {
                const inlayData = await host.readInlay(
                    inlay,
                    modelinfo.flags.includes(LLMFlags.hasImageInput) ? undefined : host.captionImage,
                );
                host.fence();
                if (inlayData?.type === "image") {
                    multimodal.push({
                        type: "image",
                        base64: inlayData.data,
                        width: inlayData.width,
                        height: inlayData.height,
                    });
                }
                if (inlayData?.type === "caption") {
                    formatedChat += `[${inlayData.data}]`;
                }
                if (inlayData?.type === "video" || inlayData?.type === "audio") {
                    if (multimodal.length === 0) {
                        multimodal.push({ type: inlayData.type, base64: inlayData.data });
                    }
                }
                if (inlayData?.type === "signature") {
                    multimodal.push({ type: "signature", base64: inlayData.data });
                }
            }
        }

        const attr: string[] = [];
        let role: "user" | "assistant" | "system" = msg.role === "user" ? "user" : "assistant";

        if (usingPromptTemplate && db.promptSettings.sendName) {
            const form = db.groupTemplate || `<{{char}}\'s Message>\n{{slot}}\n</{{char}}\'s Message>`;
            formatedChat = parse(form, {
                chatRef: chatTarget,
                chara: findCharacterbyIdwithCache(msg.saying).name,
            }).replace("{{slot}}", formatedChat);
            switch (db.groupOtherBotRole) {
                case "user":
                case "assistant":
                case "system":
                    role = db.groupOtherBotRole;
                    break;
                default:
                    role = "assistant";
                    break;
            }
        }
        const thoughts: string[] = [];
        const maxThoughtDepth = db.promptSettings?.maxThoughtTagDepth ?? -1;
        const stripped = stripThoughtsBlock(formatedChat);
        formatedChat = stripped.text;
        for (const p1 of stripped.thoughts) {
            if (maxThoughtDepth === -1 || maxThoughtDepth - ms.length <= index) {
                thoughts.push(p1);
            }
        }

        // Scripts can change the active modules between messages. Within this message, resolve each
        // path once and keep one image per match in prompt order, independent of file cache hits.
        let moduleAssets: ReturnType<AssemblyHost["moduleAssets"]> | undefined;
        let reads: Map<string, Promise<string | null>> | undefined;
        const assetPromises: Promise<string | null>[] = [];
        formatedChat = formatedChat.replace(/\{\{asset_?prompt::(.+?)\}\}/gimsu, (_match, name: string) => {
            const asset =
                currentChar.additionalAssets?.find((v) => v[0] === name) ??
                (moduleAssets ??= host.moduleAssets()).find((v) => v[0] === name);
            const path = asset ? asset[1] : name === "icon" ? (currentChar.image ?? "") : undefined;
            if (path !== undefined) {
                reads ??= new Map();
                let read = reads.get(path);
                if (!read) {
                    read = host.readAsset(path);
                    reads.set(path, read);
                }
                assetPromises.push(read);
            }
            return "";
        });
        for (const data of await Promise.all(assetPromises)) {
            multimodal.push({ type: "image", base64: data ?? "data:image/png;base64," });
        }
        host.fence();

        const chat: OpenAIChat = {
            role: role,
            content: formatedChat,
            memo: msg.chatId,
            attr: attr,
            multimodals: multimodal,
            thoughts: thoughts,
        };
        if (chat.multimodals!.length === 0) {
            delete chat.multimodals;
        }
        chats.push(chat);
        const tokens = await tokenizeChat(chat);
        currentTokens += tokens;
        const source: ContextSource = {
            kind: "message",
            tokens,
            user: msg.role === "user",
            id: msg.chatId,
            ...emptySource(chat),
        };
        sourceOf.set(chat, source);
        historySources.push(source);
        if (msg.chatId !== undefined) {
            messageSourceById.set(msg.chatId, source);
        }
        index++;
    }

    const depthPrompts = lorepmt.actives.filter((v) => (v.pos === "depth" && v.depth > 0) || v.pos === "reverse_depth");
    // Render depth-positioned lore once so token counts and late memory reselection share the same parsed output.
    const renderedDepthPrompts: { pos: (typeof depthPrompts)[number]["pos"]; depth: number; chat: OpenAIChat }[] = [];
    for (const depthPrompt of depthPrompts) {
        const chat: OpenAIChat = {
            role: depthPrompt.role,
            content: parse(resolvePosition(depthPrompt.prompt), { chatRef: chatTarget, chara: currentChar }),
        };
        renderedDepthPrompts.push({ pos: depthPrompt.pos, depth: depthPrompt.depth, chat });
        const tokens = await tokenizeChat(chat);
        currentTokens += tokens;
        addSection("lorebook", tokens);
    }

    const memoryAlgorithm = chatMemoryAlgorithm(currentChat);
    const structuredMemory = memoryAlgorithm === STRUCTURED_MEMORY_ALGORITHM;
    const memoryConfigured = memoryAlgorithm !== "none";
    let useMemory = memoryConfigured && (chatMemoryEnabled(currentChat, nowChatroom, db) || host.memoryTrim.enabled());

    let structuredSelection: MemorySelected | undefined;
    /** The card's mid-term part placed at the start of the template's first `dynamic` slot. */
    let memoryMidTerm: OpenAIChat | null = null;
    /** The card's volatile part that the prompt takes apart from the history, placed once it is formatted. */
    let memoryVolatile: OpenAIChat | null = null;

    /**
     * The section the first `dynamic` card sends in place of `memoryMidTerm`, the lore tail and
     * `memoryVolatile`; null when those go there themselves.
     */
    let dynamicPlacement = null as DynamicPlacement | null;
    /** What the section and the current point cost beyond the three entries they replace. */
    let dynamicExtra = 0;
    /** The prompt did not fit with the section as it was, so this send compacts it. */
    let dynamicCompact = false;
    /** The prompt does not fit with any section, so the `dynamic` card sends those three entries. */
    let dynamicOff = false;
    const countTextTokens = async (text: string) =>
        Math.max(0, (await tokenizeChat({ role: "system", content: text })) - chatAdditonalTokens);
    let keptLoreTokens: Map<string, number> | undefined;
    const retainedLoreTokens = async (): Promise<ReadonlyMap<string, number> | undefined> => {
        if (keptLoreChanged.size === 0) return undefined;
        if (!keptLoreTokens) {
            keptLoreTokens = new Map(
                await Promise.all(
                    [...keptLoreChanged].map(async ([key, text]) => [key, await countTextTokens(text)] as const),
                ),
            );
        }
        return keptLoreTokens;
    };
    /**
     * Plans the section with everything as it is now. `frontChanged`: what stands in front of the `dynamic`
     * card is not what the last send had there, as far as is known.
     */
    const planDynamic = async (frontChanged: boolean): Promise<void> => {
        dynamicPlacement = null;
        dynamicExtra = 0;
        if (!dynamicOptions || dynamicOff) {
            return;
        }
        const selected = structuredSelection;
        const snapshot = lorePlaced?.snapshot;
        const cardSlots = snapshot && snapshot.reasons.size === 0 ? (snapshot.previous?.slots ?? []) : [];
        const retainedTokens = await retainedLoreTokens();
        const planned = await planDynamicPlacement({
            options: dynamicOptions,
            requestId: input.generationId,
            ...(selected?.dynamic
                ? {
                      memory: {
                          selection: selected.dynamic,
                          maximum: selected.budget.maximum,
                          hasCard: selected.items.length > 0,
                      },
                  }
                : {}),
            lore: {
                selection: dynamicLoreSelection(),
                budget: lorepmt.budget,
                cardRetainedTokens: cardSlots
                    .filter(({ entry }) => snapshot!.renderedRetained.has(entry))
                    .reduce((sum, { tokens }) => sum + tokens, 0),
                retained: keptLore,
                retainedTaken: keptLoreTaken,
                ...(retainedTokens ? { retainedTokens } : {}),
            },
            ...(dynamicCompact ? { rebuild: "context" } : frontChanged ? { rebuild: "prefixChanged" } : {}),
            tokenizer: { tokenizeChat },
            countTokens: countTextTokens,
        });
        if (planned) {
            let replaced = lorePlaced?.tailTokens ?? 0;
            for (const entry of [memoryMidTerm, memoryVolatile]) {
                replaced += entry ? await cardTextTokens({ tokenizeChat }, entry.content) : 0;
            }
            dynamicPlacement = planned;
            dynamicExtra = planned.tokens - replaced;
        }
    };
    /** Compacts a section that continues the last send's, to make room. False, and nothing changed, when that frees none. */
    const compactDynamic = async (): Promise<boolean> => {
        const [placement, extra] = [dynamicPlacement, dynamicExtra];
        if (!placement || dynamicCompact || !continuesSection(placement)) {
            return false;
        }
        dynamicCompact = true;
        await planDynamic(false);
        if (dynamicExtra < extra) {
            return true;
        }
        dynamicCompact = false;
        [dynamicPlacement, dynamicExtra] = [placement, extra];
        return false;
    };
    /**
     * One step to make room when the prompt does not fit with the section: compacts it, or gives it up for
     * the text of the card and the tail, which name no item. False when neither frees anything.
     */
    const shrinkDynamic = async (): Promise<boolean> => {
        if (await compactDynamic()) {
            return true;
        }
        if (!dynamicPlacement || dynamicExtra <= 0) {
            return false;
        }
        dynamicOff = true;
        await planDynamic(false);
        return true;
    };
    const committedFront = dynamicOptions?.committed?.front;
    // Unless its range is fixed, history in front of the `dynamic` card grows with every turn.
    const beforeSection = promptTemplate?.slice(
        0,
        promptTemplate.findIndex(({ type }) => type === "dynamic"),
    );
    const historyRangeGrowsInFront =
        beforeSection?.some(
            (card) => card.type === "chat" && (card.rangeEnd === "end" || card.rangeEnd < 0 || card.rangeStart < 0),
        ) === true;
    const historyGrowsInFront = committedFront !== undefined && historyRangeGrowsInFront;
    // Structured Memory fits its history to the section once it selected (`settleDynamic`).
    if (!(useMemory && structuredMemory)) {
        await planDynamic(historyGrowsInFront);
        currentTokens += dynamicExtra;
    }
    if (memoryConfigured && !useMemory && currentTokens > maxContextTokens) {
        // Count the entries the trim below would drop using the same token accounting. Ask only
        // when at least one dropped chat history entry has text or multimodals.
        let tokens = currentTokens;
        let dropped = 0;
        while (tokens > maxContextTokens && chats.length - dropped > 1) {
            tokens -= await tokenizeChat(chats[dropped]);
            dropped++;
        }
        if (chats.slice(historyStart, dropped).some(keptEntry)) {
            useMemory = (await host.memoryTrim.confirm()) === "memory";
            host.fence();
        }
        if (useMemory && structuredMemory) {
            currentTokens -= dynamicExtra;
            dynamicPlacement = null;
            dynamicExtra = 0;
        }
    }
    const postTrimDynamicMismatch = dynamicSlotMismatchAlert((useMemory && structuredMemory) || loreCacheConfigured);
    if (postTrimDynamicMismatch) {
        return postTrimDynamicMismatch;
    }

    /**
     * The history entries the final re-check never removes (HypaV3's select-only or initial tail,
     * Structured Memory's raw window), by identity; a system message `pushPrompts` merges one into
     * joins them.
     */
    const protectedEntries = new Set<OpenAIChat>();
    const bufferedCoveredEntries = new Set<OpenAIChat>();
    const bufferedCoveredSources = new Set<ContextSource>();
    let memoryTask: MemoryTaskHandOff | undefined;
    let memoryVectorWarm: MemoryTaskBase | undefined;
    let memoryPlacement: PlacementSnapshot | undefined;
    let memoryCoalesce: ((reason: MemoryCoalesceReason, tokenDelta?: number) => Promise<MemorySelection>) | undefined;
    let memoryRetrim: ((tokenDelta: number) => Promise<MemorySelection>) | undefined;
    let memoryManifestMeta: StructuredMemoryManifestMeta | undefined;
    let memoryPrecedingPrefixHash: string | undefined;
    let memoryPrefixChanged = false;
    let checkedMemoryPrefix = false;
    /** What the Structured Memory step has to say on the reply (`generationInfo.memory`). */
    let memoryReceipt: MemoryReceipt | undefined;
    /** The memory branch that ran, for the report. */
    let memoryRun: MemoryRun | null = null;
    // Transmission order between the single `lorebook` card, the first `memory` card, and the first `chat` card.
    let loreTemplateIndex = -1;
    let firstMemoryTemplateIndex = -1;
    let firstChatTemplateIndex = -1;
    if (promptTemplate) {
        for (let i = 0; i < promptTemplate.length; i++) {
            const item = promptTemplate[i];
            if (item.type === "lorebook" && loreTemplateIndex === -1) loreTemplateIndex = i;
            if (item.type === "memory" && firstMemoryTemplateIndex === -1) firstMemoryTemplateIndex = i;
            if (item.type === "chat" && firstChatTemplateIndex === -1) firstChatTemplateIndex = i;
        }
    }
    const templateCoordinationEligible =
        lorePlaced?.snapshot !== undefined && useMemory && structuredMemory && templateHasDynamicSlot;
    const templateCoordinatedExplicitMemory =
        templateCoordinationEligible && !host.memoryJob.preview && !input.ooc && firstMemoryTemplateIndex !== -1;
    const templateMemoryBeforeLore =
        templateCoordinationEligible && firstMemoryTemplateIndex !== -1 && firstMemoryTemplateIndex < loreTemplateIndex;
    const memoryPrevious = host.memoryJob.structuredMemory.placement?.previous;
    const coordinatedPlacement =
        templateCoordinationEligible && !host.memoryJob.preview && !input.ooc && memoryPrevious !== undefined;
    const memoryBeforeLore = coordinatedPlacement && templateMemoryBeforeLore;
    const loreBeforeMemory = coordinatedPlacement && !templateMemoryBeforeLore;
    const sameLoreSlots = (prevSlots: readonly LoreSlot[], nextSlots: readonly LoreSlot[]) =>
        prevSlots.length === nextSlots.length && prevSlots.every((slot, i) => slot.text === nextSlots[i].text);
    const loreCardChanged = (placed: LorePlaced | null): boolean => {
        const snapshot = placed?.snapshot;
        const previous = snapshot?.previous;
        if (!snapshot || !previous) {
            return false;
        }
        if (previous.cardHash !== undefined) {
            return loreCardHash(placed.card) !== previous.cardHash;
        }
        return snapshot.reasons.size > 0 && !sameLoreSlots(previous.slots, snapshot.next.slots);
    };
    /** The no-memory trim ledger after the trim loop: its headroom and the entries it would drop next. */
    let trimLedger = null as { headroom: number; next: OpenAIChat[] } | null;
    /** The no-memory trim over the history as built, for the lore and the section as they are now. */
    let trimPlain: (() => Promise<AssembledPrompt | null>) | undefined;
    /** The `dynamicExtra` the history is trimmed for. */
    let trimmedExtra = 0;
    const loreTokens = () => (lorePlaced ? lorePlaced.cardTokens + lorePlaced.tailTokens : 0);
    /**
     * Counts the card and the tail again after they changed past the first template pass, and moves
     * the `lorebook` section and the trim headroom by the difference. The difference has either sign:
     * entries that leave the tail for the card each add a message's overhead.
     */
    const recountLore = async (placed: LorePlaced): Promise<number> => {
        let cardTokens = 0;
        for (const chat of placed.card) {
            cardTokens += await tokenizeChat(chat);
        }
        let retainedTokens = 0;
        for (const chat of placed.retained) {
            retainedTokens += await tokenizeChat(chat);
        }
        const tailTokens = placed.tail ? await tokenizeChat(placed.tail) : 0;
        const delta = cardTokens + tailTokens - placed.cardTokens - placed.tailTokens;
        addSection("lorebook", delta);
        if (trimLedger) {
            trimLedger.headroom -= delta;
        }
        placed.cardTokens = cardTokens;
        placed.retainedTokens = retainedTokens;
        placed.tailTokens = tailTokens;
        return delta;
    };
    const mergesSystemEntries =
        db.aiModel.startsWith("gpt") ||
        db.aiModel.startsWith("claude") ||
        db.aiModel === "openrouter" ||
        db.aiModel === "reverse_proxy";
    const mergedLoreTokens = async (card: readonly OpenAIChat[], tail: OpenAIChat | null): Promise<number> => {
        const merged: OpenAIChat[] = [];
        for (const chat of card) {
            if (blankEntry(chat)) {
                continue;
            }
            const prev = merged.at(-1);
            if (
                mergesSystemEntries &&
                chat.role === "system" &&
                prev &&
                prev.role === "system" &&
                prev.memo === chat.memo &&
                prev.name === chat.name &&
                !prev.cachePoint &&
                !chat.cachePoint
            ) {
                merged[merged.length - 1] = { ...prev, content: prev.content + "\n\n" + chat.content };
            } else {
                merged.push(chat);
            }
        }
        let total = 0;
        for (const chat of merged) {
            total += await tokenizeChat(chat);
        }
        if (tail) {
            total += await tokenizeChat(tail);
        }
        return total;
    };
    /**
     * A reason to rebuild the snapshot's card that shows only after the first template pass. The card
     * and the tail are placed again from the texts already rendered, and counted again. Returns a
     * non-positive budget adjustment for history trimming: system-entry merging can absorb per-message
     * framing overhead when entries move from the tail into the card, and actual post-merge overflow is
     * enforced by the final token recheck.
     */
    const addLoreReason = async (placed: LorePlaced, reason: "memoryRebuilt" | "prefixChanged"): Promise<number> => {
        const snapshot = placed.snapshot;
        if (!snapshot || snapshot.reasons.has(reason)) {
            return 0;
        }
        const beforeCard = placed.card;
        const beforeTail = placed.tail;
        snapshot.reasons.add(reason);
        const next = composeLoreSnapshot({
            previous: snapshot.previous,
            reasons: snapshot.reasons,
            entries: snapshot.entries,
            retained: snapshot.renderedRetained,
        });
        placed.card = next.card;
        placed.retained = next.retained;
        placed.moved = next.moved;
        placed.tail = next.tail;
        snapshot.next = next.next;
        unformated.lorebook = next.card;
        const rawDelta = await recountLore(placed);
        if (!mergesSystemEntries) {
            return Math.min(0, rawDelta);
        }
        const mergedDelta =
            (await mergedLoreTokens(next.card, next.tail)) - (await mergedLoreTokens(beforeCard, beforeTail));
        return templateCoordinationEligible ? Math.min(0, mergedDelta) : Math.min(0, rawDelta, mergedDelta);
    };

    if (triggerResult?.additonalSysPrompt.promptend) {
        unformated.postEverything.push({ role: "system", content: triggerResult.additonalSysPrompt.promptend });
    }
    // continue chat model
    if (
        input.continue &&
        (db.aiModel.startsWith("claude") ||
            refusesPrefill(db.aiModel) ||
            db.aiModel.startsWith("gpt") ||
            db.aiModel.startsWith("openrouter") ||
            db.aiModel.startsWith("reverse_proxy"))
    ) {
        unformated.postEverything.push({ role: "system", content: "[Continue the last response]" });
    }

    const implicitPrefix = new Set<OpenAIChat>();
    const automaticCachePoints = db.automaticCachePoint && !hasCachePoint;
    let latestUserSource: ContextSource | undefined;
    let formated: OpenAIChat[] = [];
    /**
     * The index in `formated` the dynamic text (the lore tail, then volatile memory) goes to: where the
     * format pass reached the template's first `dynamic` card. Null without one. Entries placed in front
     * of it later move it along.
     */
    let dynamicAt: number | null = null;
    /** Keeps `dynamicAt` on its place after `formated` gained (`1`) or lost (`-1`) the entry at `index`. */
    const shiftDynamic = (index: number, change: 1 | -1) => {
        if (dynamicAt !== null && (change === 1 ? index <= dynamicAt : index < dynamicAt)) {
            dynamicAt += change;
        }
    };
    const canMergeSystemEntry = (
        last: OpenAIChat | undefined,
        chat: OpenAIChat,
        chatSection: PromptSection,
    ): last is OpenAIChat =>
        Boolean(
            mergesSystemEntries &&
            chat.role === "system" &&
            last &&
            last.role === "system" &&
            last.memo === chat.memo &&
            last.name === chat.name &&
            entrySections.get(last) === chatSection &&
            !last.cachePoint &&
            !chat.cachePoint &&
            !(chatSection === "history" && automaticCachePoints) &&
            longTermMemoryEntries.has(last) === longTermMemoryEntries.has(chat) &&
            !implicitPrefix.has(chat) &&
            !(latestUserSource && provenanceOf(chat)?.sources.includes(latestUserSource)) &&
            // Entries on the two sides of a `dynamic` card stay apart, with or without dynamic text.
            formated.length !== dynamicAt,
        );
    /**
     * Conservative check when the current card has no non-blank entries yet: a later static system
     * card could still merge into `last`, keeping `last`'s trailing whitespace as internal text.
     */
    const canMergeLaterStaticSystem = (last: OpenAIChat | undefined): boolean =>
        Boolean(
            mergesSystemEntries &&
            last &&
            last.role === "system" &&
            entrySections.get(last) === "static" &&
            !last.cachePoint &&
            formated.length !== dynamicAt,
        );
    /**
     * Normalizes formatted prefix entries the way assembly transmits them: final trimming strips
     * outer whitespace on sealed entries (and leading whitespace on `last`), while preserving
     * `last`'s trailing whitespace when the next entry can merge into it via `"\n\n"`. Internal
     * memory tracking tags are stripped after trimming, matching `formated.map(trim)` -> `takeItemTags`.
     */
    const prefixEntriesForHash = (
        entries: readonly OpenAIChat[],
        preserveLastTrailing: boolean,
    ): Pick<OpenAIChat, "role" | "content">[] =>
        entries.map((entry, index) => {
            const isLast = index === entries.length - 1;
            const trimmed = isLast && preserveLastTrailing ? entry.content.trimStart() : entry.content.trim();
            const content = entrySections.get(entry) === "memory" ? stripCardItemTags(trimmed) : trimmed;
            return { role: entry.role, content };
        });
    const prefixHashBeforeCard = (entries: readonly OpenAIChat[], section: PromptSection): string => {
        const firstEntry = entries.find((chat) => !blankEntry(chat));
        const last = formated.at(-1);
        const preserveLastTrailing = firstEntry
            ? canMergeSystemEntry(last, firstEntry, memoryEntries.has(firstEntry) ? "memory" : section)
            : section === "static" && canMergeLaterStaticSystem(last);
        return lorePrefixHash(prefixEntriesForHash(formated, preserveLastTrailing));
    };
    /** The entries `pushPrompts` made by merging, which only `formated` holds. */
    const mergedEntries = new Set<OpenAIChat>();
    function pushPrompts(cha: OpenAIChat[], section: PromptSection = "static") {
        for (const chat of cha) {
            if (blankEntry(chat)) {
                continue;
            }
            const chatSection = memoryEntries.has(chat) ? "memory" : section;
            entrySections.set(chat, chatSection);
            if (!mergesSystemEntries) {
                formated.push(chat);
                continue;
            }
            if (chat.role === "system") {
                const last = formated.at(-1);
                if (canMergeSystemEntry(last, chat, chatSection)) {
                    const into = provenanceOf(last);
                    const from = provenanceOf(chat);
                    // A later chat range can push the same history object again: merge into a copy,
                    // so the other occurrence keeps its own text.
                    let endf = last;
                    if (!mergedEntries.has(last)) {
                        endf = { ...last };
                        entrySections.set(endf, chatSection);
                        mergedEntries.add(endf);
                        formated[formated.length - 1] = endf;
                        if (protectedEntries.has(last)) {
                            protectedEntries.add(endf);
                        }
                        if (bufferedCoveredEntries.has(last)) {
                            bufferedCoveredEntries.add(endf);
                        }
                        if (prefixMemoryEntries.has(last)) {
                            prefixMemoryEntries.add(endf);
                        }
                        if (longTermMemoryEntries.has(last)) {
                            longTermMemoryEntries.add(endf);
                        }
                    }
                    if (into || from) {
                        const merged = mergedProvenance.get(endf) ?? {
                            sources: into?.sources.slice() ?? [],
                            memory: !!into?.memory,
                            untraced: !!into?.untraced,
                        };
                        // A part with no source, or memory joined with history, cannot be attributed.
                        merged.untraced ||= !into || !from || from.untraced || into.memory !== from.memory;
                        merged.memory ||= !!from?.memory;
                        // A repeated range can merge an entry into itself; append only its original sources.
                        const length = from?.sources.length ?? 0;
                        for (let i = 0; i < length; i++) {
                            merged.sources.push(from!.sources[i]);
                        }
                        mergedProvenance.set(endf, merged);
                    }
                    endf.content += "\n\n" + chat.content;
                    if (protectedEntries.has(chat)) {
                        delete endf.removable;
                        protectedEntries.add(endf);
                    }
                    if (!bufferedCoveredEntries.has(chat)) {
                        bufferedCoveredEntries.delete(endf);
                    }
                    if (prefixMemoryEntries.has(chat)) {
                        prefixMemoryEntries.add(endf);
                    }
                    if (longTermMemoryEntries.has(chat)) {
                        longTermMemoryEntries.add(endf);
                    }
                } else {
                    formated.push(chat);
                }
                formated.at(-1)!.content += "";
            } else {
                formated.push(chat);
            }
        }
    }

    let promptBodyformatedForChatStore: OpenAIChat[] = [];
    function pushPromptInfoBody(
        role: "function" | "system" | "user" | "assistant",
        fmt: string,
        promptBody: OpenAIChat[],
    ) {
        if (!fmt.trim()) {
            return;
        }
        promptBody.push({ role: role, content: parse(fmt, { chatRef: chatTarget }) });
    }
    const promptText = db.promptInfoInsideChat && db.promptTextInfoInsideChat;

    /** The `persona`/`description`/`authornote`/`memory` card's inner format over `pmt`. */
    const innerFormat = (
        pmt: OpenAIChat[],
        card: PromptItemTyped | { type: "authornote"; innerFormat?: string; defaultText?: string },
        position: boolean,
        slot: (content: string) => string,
    ) => {
        if (card.innerFormat && pmt.length > 0) {
            for (let i = 0; i < pmt.length; i++) {
                pmt[i].content = parse(position ? positionParser(card.innerFormat, card.type) : card.innerFormat, {
                    chatRef: chatTarget,
                    chara: currentChar,
                }).replace("{{slot}}", slot(pmt[i].content));
                if (promptText) {
                    pushPromptInfoBody(pmt[i].role, card.innerFormat, promptBodyformatedForChatStore);
                }
            }
        }
    };

    const formatStaticTemplateCard = (card: PromptItem) => {
        switch (card.type) {
            case "persona": {
                const pmt = clone(unformated.personaPrompt);
                applyPromptBlockRole(pmt, card.role2);
                innerFormat(pmt, card, true, (content) => content);
                pushPrompts(pmt);
                break;
            }
            case "description": {
                const pmt = getDescriptionPrompts(card.role2);
                innerFormat(pmt, card, true, (content) => content);
                pushPrompts(pmt);
                break;
            }
            case "authornote": {
                const pmt = clone(unformated.authorNote);
                applyPromptBlockRole(pmt, card.role2);
                innerFormat(pmt, card, true, (content) => content || card.defaultText || "");
                pushPrompts(pmt);
                break;
            }
            case "postEverything": {
                pushPrompts(unformated.postEverything);
                if (usingPromptTemplate && db.promptSettings.postEndInnerFormat) {
                    pushPrompts([{ role: "system", content: db.promptSettings.postEndInnerFormat }]);
                }
                break;
            }
            case "plain":
            case "jailbreak":
            case "cot": {
                if (!db.jailbreakToggle && card.type === "jailbreak") {
                    break;
                }
                if (!db.chainOfThought && card.type === "cot") {
                    break;
                }
                const prompt = plainCardPrompt(card);
                if (promptText && card.type2 !== "globalNote") {
                    pushPromptInfoBody(prompt.role, prompt.content, promptBodyformatedForChatStore);
                }
                pushPrompts([prompt]);
                break;
            }
            case "chatML": {
                const prompts = parseChatML(card.text, (text) => parse(text));
                if (prompts) {
                    pushPrompts(prompts);
                }
                break;
            }
            case "dynamic": {
                // Only the first one marks the place; a later one adds nothing.
                dynamicAt ??= formated.length;
                break;
            }
            case "cache": {
                let pointer = formated.length - 1;
                let depthRemaining = card.depth;
                while (pointer >= 0) {
                    if (depthRemaining === 0) {
                        break;
                    }
                    if (formated[pointer].role === card.role || card.role === "all") {
                        formated[pointer].cachePoint = true;
                        depthRemaining--;
                    }
                    pointer--;
                }
                break;
            }
        }
    };

    if (templateCoordinationEligible && lorePlaced && mergesSystemEntries) {
        // Use the same merged snapshot budget for initial selection and any later lore rebuild.
        // The context report still uses the raw per-message counts.
        currentTokens +=
            (await mergedLoreTokens(lorePlaced.card, lorePlaced.tail)) - lorePlaced.cardTokens - lorePlaced.tailTokens;
    }

    // Format pre-history static cards ahead of `lorebook`/`memory` once so a real prefix change can
    // reclaim retained lore and long-term memory space before initial selection checks the budget.
    let nextTemplateIndex = 0;
    let preCoalesceReason: MemoryCoalesceReason | undefined;
    if (promptTemplate && useMemory && structuredMemory) {
        const beforeChat = (index: number) =>
            index !== -1 && (firstChatTemplateIndex === -1 || index < firstChatTemplateIndex);
        const memoryPreHash = () => lorePrefixHash(prefixEntriesForHash(formated, false));
        const formatTemplateRange = (start: number, end: number) => {
            for (let i = start; i < end; i++) {
                formatStaticTemplateCard(promptTemplate[i]);
            }
            nextTemplateIndex = end;
        };
        if (
            memoryBeforeLore &&
            templateCoordinatedExplicitMemory &&
            memoryPrevious?.precedingPrefixHash !== undefined &&
            beforeChat(firstMemoryTemplateIndex)
        ) {
            formatTemplateRange(0, firstMemoryTemplateIndex);
            if (memoryPreHash() !== memoryPrevious.precedingPrefixHash) {
                memoryPrefixChanged = true;
                preCoalesceReason = "preceding_prefix_changed";
                if (lorePlaced?.snapshot?.previous) {
                    currentTokens += await addLoreReason(lorePlaced, "prefixChanged");
                }
            }
        } else if (
            !templateMemoryBeforeLore &&
            beforeChat(loreTemplateIndex) &&
            (lorePlaced?.snapshot?.previous !== undefined ||
                (loreBeforeMemory &&
                    templateCoordinatedExplicitMemory &&
                    memoryPrevious?.precedingPrefixHash !== undefined))
        ) {
            formatTemplateRange(0, loreTemplateIndex);
            if (lorePlaced?.snapshot) {
                const prefix = prefixHashBeforeCard(unformated.lorebook, "static");
                lorePlaced.snapshot.prefix = prefix;
                if (lorePlaced.snapshot.previous && lorePlaced.snapshot.previous.prefix !== prefix) {
                    currentTokens += await addLoreReason(lorePlaced, "prefixChanged");
                    lorePlaced.snapshot.prefix = prefixHashBeforeCard(unformated.lorebook, "static");
                    if (loreBeforeMemory) {
                        preCoalesceReason = "preceding_prefix_changed";
                    }
                }
            }
            pushPrompts(unformated.lorebook);
            nextTemplateIndex = loreTemplateIndex + 1;
            if (loreBeforeMemory && !preCoalesceReason && loreCardChanged(lorePlaced)) {
                preCoalesceReason = "lore_changed";
            }
            if (
                loreBeforeMemory &&
                templateCoordinatedExplicitMemory &&
                memoryPrevious?.precedingPrefixHash !== undefined &&
                beforeChat(firstMemoryTemplateIndex)
            ) {
                formatTemplateRange(nextTemplateIndex, firstMemoryTemplateIndex);
                if (!preCoalesceReason && memoryPreHash() !== memoryPrevious.precedingPrefixHash) {
                    preCoalesceReason = "intervening_prefix_changed";
                }
            }
        }
    }

    let beforeMemory: { chat: OpenAIChat; signature: EntrySignature }[] = [];
    if (useMemory) {
        // The entries before the step, for the sources of the copies an algorithm returns.
        beforeMemory = chats.map((chat) => ({ chat, signature: entrySignature(chat) }));
        input.stageTimings.stage1Duration = Date.now() - stage1Start;
        const stage2Start = Date.now();
        host.stage("memory");
        const memoryTokenizer = { tokenizeChat };
        try {
            if (structuredMemory) {
                const initialCoalesce =
                    preCoalesceReason ??
                    (loreBeforeMemory && loreCardChanged(lorePlaced) ? ("lore_changed" as const) : undefined);
                const step = await structuredMemoryStep(host, {
                    chats,
                    historyStart,
                    ms,
                    greeting: structuredGreeting,
                    messages: currentChat.message,
                    sourceGeneration: currentChatGeneration,
                    continueMessageId: input.continueMessageId,
                    currentTokens,
                    maxContextTokens,
                    tokenizer: memoryTokenizer,
                    useDynamicSlot: templateHasDynamicSlot,
                    ...(initialCoalesce ? { coalescePendingLongTerm: initialCoalesce } : {}),
                });
                host.fence();
                if (step.type === "error") {
                    return { type: "error", error: step.error };
                }
                if (step.type === "alert") {
                    return { type: "alert", error: step.error, code: step.code };
                }
                const { selected } = step;
                chats = selected.chats;
                if (selected.prefixMemory && selected.prefixMemoryCount > 0) {
                    const count = Math.min(selected.prefixMemoryCount, selected.chats.length);
                    for (let i = 0; i < count; i++) {
                        prefixMemoryEntries.add(selected.chats[i]);
                    }
                    if (selected.longTermPrefixMemory && selected.chats.length > 0) {
                        longTermMemoryEntries.add(selected.chats[0]);
                    }
                }
                currentTokens = selected.currentTokens;
                for (const entry of selected.protectedEntries) {
                    protectedEntries.add(entry);
                }
                for (const entry of selected.bufferedCoveredEntries) {
                    bufferedCoveredEntries.add(entry);
                    const source = sourceOf.get(entry);
                    if (source) {
                        bufferedCoveredSources.add(source);
                    }
                }
                memoryMidTerm = selected.midTerm;
                memoryVolatile = selected.volatile;
                memoryTask = step.memoryTask;
                memoryVectorWarm = step.memoryVectorWarm;
                memoryPlacement = selected.placement;
                structuredSelection = selected;
                memoryCoalesce = step.coalesce;
                memoryRetrim = step.retrim;
                memoryManifestMeta = step.manifestMeta;
                // When `longTerm` precedes `lorebook`, its actual transmitted effect is checked by the
                // lorebook prefix hash once the `memory` card has been formatted (`case "lorebook"`).
                memoryReceipt = step.receipt;
                memoryRun = {
                    kind: "structuredMemory",
                    coverage: selected.coverage,
                    budget: selected.budget.maximum,
                    budgetReduced: selected.budget.reduced,
                    manifest: step.manifest,
                };
            } else if (memoryAlgorithm === "hypaMemoryV3") {
                const job = host.memoryJob;
                const sources =
                    job.preview && job.tasks ? null : hypaV3Sources(chats, historyStart, greetingSource, ms);
                const tokensBeside = currentTokens - dynamicExtra;
                const runStep = () =>
                    hypaV3Step(host, {
                        chats,
                        currentTokens: tokensBeside + dynamicExtra,
                        maxContextTokens,
                        room: {
                            message: durableMessages,
                            firstMessageDisabled: currentChat.firstMessageDisabled,
                            hypaV3Data: currentChat.hypaV3Data,
                        },
                        tokenizer: memoryTokenizer,
                        sources,
                        historyStart,
                        sourceGeneration:
                            greetingSource && greetingSource.generation !== currentChatGeneration
                                ? undefined
                                : currentChatGeneration,
                    });
                let step = await runStep();
                host.fence();
                while (step.type === "error" && step.error.startsWith(TOO_MUCH_TOKEN) && (await shrinkDynamic())) {
                    step = await runStep();
                    host.fence();
                }
                if (step.type === "error") {
                    return { type: "error", error: step.error };
                }
                chats = step.chats;
                currentTokens = step.currentTokens;
                for (const entry of step.protectedEntries) {
                    protectedEntries.add(entry);
                }
                memoryTask = step.memoryTask;
                // The task owns the original history. Isolate only the retained entries before formatting
                // and editRequest can change them, including their mutable media and thought lists.
                if (memoryTask) {
                    chats = chats.map((entry) => {
                        const source = sourceOf.get(entry);
                        if (!source) return entry;
                        const copy = copyHistoryEntry(entry);
                        sourceOf.set(copy, source);
                        if (protectedEntries.has(entry)) protectedEntries.add(copy);
                        return copy;
                    });
                }
                memoryRun = {
                    kind: "hypaV3",
                    coverage: step.coverage,
                    budget: step.budget.memoryTokens,
                    budgetReduced: step.budget.reduced,
                    meter: step.meter,
                };

                currentChat = host.chat();
            }
        } finally {
            host.endMemoryProgress();
        }
        host.stage("preparing");
        input.stageTimings.stage2Duration = Date.now() - stage2Start;
        for (const chat of chats) {
            if (chat.memo === "supaMemory" || chat.memo === "hypaMemory") {
                memoryEntries.add(chat);
            }
        }
        adoptSources(chats, beforeMemory, sourceOf, messageSourceById);
    } else {
        input.stageTimings.stage1Duration = Date.now() - stage1Start;
        const untrimmed = { chats, tokens: currentTokens - dynamicExtra, lore: loreTokens() };
        trimPlain = async () => {
            let tokens = untrimmed.tokens + loreTokens() - untrimmed.lore + dynamicExtra;
            let first = 0;
            while (tokens > maxContextTokens) {
                if (untrimmed.chats.length - first <= 1) {
                    return { type: "error", error: TOO_MUCH_TOKEN + "\n\nRequired Tokens: " + tokens };
                }
                tokens -= await tokenizeChat(untrimmed.chats[first]);
                first++;
            }
            chats = untrimmed.chats.slice(first);
            currentTokens = tokens;
            trimmedExtra = dynamicExtra;
            // The first kept message's memo, or none (a stale one would outlive the trim).
            host.setLastMemory(chats[0]?.memo);
            // Blank entries fold into the preceding slot (or headroom), including those after the last slot.
            let end = 0;
            let queued = 0;
            for (const chat of chats) {
                if (!sourceOf.get(chat)?.empty && ++queued > TRIM_QUEUE_LENGTH) {
                    break;
                }
                end++;
            }
            trimLedger = { headroom: maxContextTokens - currentTokens, next: chats.slice(0, end) };
            return null;
        };
        let failed = await trimPlain();
        while (failed && (await shrinkDynamic())) {
            failed = await trimPlain();
        }
        if (failed) {
            return failed;
        }
    }
    const biases: [string, number][] = db.bias.concat(currentChar.bias).map((v) => [
        parse(v[0].replaceAll("\\n", "\n").replaceAll("\\r", "\r").replaceAll("\\\\", "\\"), {
            chatRef: chatTarget,
            chara: currentChar,
        }),
        v[1],
    ]);

    /** The sources of the history-side entries the memory step or the trim left (before formatting). */
    const assembledSources = new Set<ContextSource>();
    const memories: OpenAIChat[] = [];
    const wrappedMemoryEntries = new WeakSet<OpenAIChat>();
    let lastHistory: OpenAIChat | undefined;
    let latestUserHistory: OpenAIChat | undefined;
    let keptHistory: OpenAIChat[] = [];
    let keptHistorySources: (ContextSource | undefined)[] = [];

    const rebuildHistoryState = (extractLastChat = false) => {
        assembledSources.clear();
        for (const chat of chats) {
            const source = sourceOf.get(chat);
            if (source) {
                assembledSources.add(source);
            }
        }

        memories.length = 0;

        lastHistory = chats.at(-1);
        latestUserHistory = chats.findLast((chat) => sourceOf.get(chat)?.user && !blankEntry(chat));
        latestUserSource = latestUserHistory ? sourceOf.get(latestUserHistory) : undefined;
        // Templates need to keep the same trailing reply that the template-less path sets aside.
        keptHistory = [latestUserHistory ?? lastHistory, promptTemplate ? lastHistory : undefined].filter(
            (entry) => entry !== undefined,
        );
        keptHistorySources = keptHistory.map((entry) => sourceOf.get(entry));
        if (extractLastChat && !promptTemplate && lastHistory) {
            unformated.lastChat.push(lastHistory);
            chats.pop();
        }

        unformated.chats = chats
            .map((v) => {
                if (v.memo !== "supaMemory" && v.memo !== "hypaMemory") {
                    if (!protectedEntries.has(v)) {
                        v.removable = true;
                    } else {
                        delete v.removable;
                    }
                } else if (supaMemoryCardUsed) {
                    memories.push(v);
                    return { role: "system", content: "" } as OpenAIChat;
                } else if (!wrappedMemoryEntries.has(v)) {
                    v.content = `<Previous Conversation>${v.content}</Previous Conversation>`;
                    wrappedMemoryEntries.add(v);
                }
                return v;
            })
            .filter((v) => v.content.trim() !== "" || (v.multimodals && v.multimodals.length > 0));

        for (const depthPrompt of renderedDepthPrompts) {
            const depth = depthPrompt.pos === "depth" ? depthPrompt.depth : unformated.chats.length - depthPrompt.depth;
            unformated.chats.splice(depth, 0, depthPrompt.chat);
        }

        implicitPrefix.clear();
        if (promptTemplate && !supaMemoryCardUsed && structuredMemory) {
            for (const chat of unformated.chats) {
                if (templateHasDynamicSlot ? prefixMemoryEntries.has(chat) : memoryEntries.has(chat)) {
                    implicitPrefix.add(chat);
                }
            }
        }
    };

    rebuildHistoryState(true);

    if (triggerResult) {
        if (triggerResult.additonalSysPrompt.historyend) {
            unformated.lastChat.push({ role: "system", content: triggerResult.additonalSysPrompt.historyend });
        }
        if (triggerResult.additonalSysPrompt.start) {
            unformated.lastChat.unshift({ role: "system", content: triggerResult.additonalSysPrompt.start });
        }
    }

    const formatOrder = db.formatingOrder ? clone(db.formatingOrder) : db.formatingOrder;
    if (formatOrder) {
        formatOrder.push("postEverything");
    }

    let emittedHistory = false;
    const historySlices = new Map<string, OpenAIChat[]>();

    /** The manifest of a selection that took the step's place, whose trim can open or close the gap. */
    const manifestOf = (next: MemorySelected): MemorySendManifest => {
        const meta = memoryManifestMeta!;
        const gap = next.gapTokens > 0 ? (meta.gap ?? "unasked") : meta.gap === "unasked" ? undefined : meta.gap;
        return sendManifest(next, { ...meta, gap });
    };

    const applyMemorySelectionUpdate = (next: MemorySelected, resetMemoryEntrySets: boolean) => {
        chats = next.chats;
        currentTokens = next.currentTokens;
        adoptSources(chats, beforeMemory, sourceOf, messageSourceById);
        if (resetMemoryEntrySets) {
            memoryEntries.clear();
            prefixMemoryEntries.clear();
            longTermMemoryEntries.clear();
            if (next.prefixMemory && next.prefixMemoryCount > 0) {
                const count = Math.min(next.prefixMemoryCount, next.chats.length);
                for (let i = 0; i < count; i++) {
                    prefixMemoryEntries.add(next.chats[i]);
                }
                if (next.longTermPrefixMemory && next.chats.length > 0) {
                    longTermMemoryEntries.add(next.chats[0]);
                }
            }
        }
        for (const chat of chats) {
            if (isMemoryEntry(chat)) {
                memoryEntries.add(chat);
            }
        }
        protectedEntries.clear();
        for (const entry of next.protectedEntries) {
            protectedEntries.add(entry);
        }
        bufferedCoveredEntries.clear();
        bufferedCoveredSources.clear();
        for (const entry of next.bufferedCoveredEntries) {
            bufferedCoveredEntries.add(entry);
            const source = sourceOf.get(entry);
            if (source) {
                bufferedCoveredSources.add(source);
            }
        }
        memoryMidTerm = next.midTerm;
        memoryVolatile = next.volatile;
        memoryPlacement = next.placement;
        structuredSelection = next;
        memoryRun = {
            kind: "structuredMemory",
            coverage: next.coverage,
            budget: next.budget.maximum,
            budgetReduced: next.budget.reduced,
            manifest: manifestOf(next),
        };
        rebuildHistoryState();
        historySlices.clear();
    };

    const applyMemoryCoalesce = async (
        reason: MemoryCoalesceReason,
        tokenDelta = 0,
    ): Promise<AssembledPrompt | null> => {
        if (emittedHistory || !memoryCoalesce || !structuredSelection || !memoryManifestMeta) {
            return null;
        }
        const run = memoryCoalesce;
        memoryCoalesce = undefined;
        const next = await run(reason, tokenDelta);
        trimmedExtra = 0;
        host.fence();
        if (next.type === "error") {
            return { type: "error", error: next.error };
        }
        if (next.type === "alert") {
            return { type: "alert", error: next.error, code: next.code };
        }
        applyMemorySelectionUpdate(next, true);
        return null;
    };

    const applyMemoryRetrim = async (tokenDelta: number): Promise<AssembledPrompt | null> => {
        if (tokenDelta === 0 || emittedHistory || !memoryRetrim || !structuredSelection || !memoryManifestMeta) {
            return null;
        }
        const next = await memoryRetrim(tokenDelta);
        host.fence();
        if (next.type === "error") {
            return { type: "error", error: next.error };
        }
        if (next.type === "alert") {
            return { type: "alert", error: next.error, code: next.code };
        }
        // Keep `memoryEntries`/`prefixMemoryEntries`/`longTermMemoryEntries` intact because `case "memory"`
        // may already have emitted cloned/merged memory entries into `formated` (memory-before-lore order).
        applyMemorySelectionUpdate(next, false);
        return null;
    };

    /** The hash of `entries` in front of the first `dynamic` card, as assembly places them. */
    const assembledFrontHash = (entries: readonly OpenAIChat[]): string =>
        dynamicFrontHash(
            entries.map((entry) => {
                const content = entry.content.trim();
                const memory = memoryEntries.has(entry) || entrySections.get(entry) === "memory";
                return { ...entry, content: memory ? stripCardItemTags(content) : content };
            }),
        );
    /**
     * Plans the section with everything it depends on settled but the history, and fits the history to it.
     * Runs before the first history entry is placed; only then can history still leave or come back.
     */
    const settleDynamic = async (): Promise<AssembledPrompt | null> => {
        if (!trimPlain && !structuredSelection) {
            // HypaV3 selected its summaries with the section counted; the final recheck counts what changed.
            return null;
        }
        // Implicit long-term entries that are not placed yet go right in front of the card.
        const unplaced = [...implicitPrefix].filter((entry) => !formated.includes(entry));
        const frontChanged =
            dynamicAt === null || !committedFront
                ? historyGrowsInFront
                : assembledFrontHash([...formated.slice(0, dynamicAt), ...unplaced]) !== committedFront.assembled;
        const fit = async (): Promise<AssembledPrompt | null> => {
            if (trimPlain) {
                const failed = await trimPlain();
                if (!failed) {
                    rebuildHistoryState();
                    historySlices.clear();
                }
                return failed;
            }
            // Trimming can prune the excerpts of messages it leaves, and with them the section. Each pass
            // after the first only trims further, so the passes end.
            for (let pass = 0; pass < 4; pass++) {
                const delta = dynamicExtra - trimmedExtra;
                if (delta === 0 || (pass > 0 && delta < 0 && dynamicPlacement)) {
                    break;
                }
                const failed = await applyMemoryRetrim(delta);
                if (failed) {
                    return failed;
                }
                trimmedExtra += delta;
                await planDynamic(frontChanged);
            }
            return null;
        };
        await planDynamic(frontChanged);
        let failed = await fit();
        while (failed && (await shrinkDynamic())) {
            failed = await fit();
        }
        return failed;
    };

    if (promptTemplate) {
        const template = promptTemplate;
        const systemizedEntries = new Map<OpenAIChat, OpenAIChat>();
        const emittedPrefix = new Set<OpenAIChat>();
        for (let cardIndex = nextTemplateIndex; cardIndex < template.length; cardIndex++) {
            const card = template[cardIndex];
            switch (card.type) {
                case "persona":
                case "description":
                case "authornote":
                case "postEverything":
                case "plain":
                case "jailbreak":
                case "cot":
                case "chatML":
                case "dynamic":
                case "cache": {
                    formatStaticTemplateCard(card);
                    break;
                }
                case "lorebook": {
                    if (lorePlaced?.snapshot) {
                        // The entries in front of the card. Normalize whitespace that final trimming
                        // removes (keeping `last`'s trailing whitespace when the next entry will merge
                        // into it) and strip internal memory tracking tags so an identical transmitted
                        // prefix keeps the same hash.
                        const prefix = prefixHashBeforeCard(unformated.lorebook, "static");
                        lorePlaced.snapshot.prefix = prefix;
                        if (
                            lorePlaced.snapshot.previous &&
                            (lorePlaced.snapshot.previous.prefix !== prefix ||
                                (memoryBeforeLore && memoryPrefixChanged))
                        ) {
                            const loreDelta = await addLoreReason(lorePlaced, "prefixChanged");
                            lorePlaced.snapshot.prefix = prefixHashBeforeCard(unformated.lorebook, "static");
                            let appliedLoreDelta = false;
                            if (loreBeforeMemory && memoryCoalesce && !emittedHistory) {
                                appliedLoreDelta = true;
                                const coalesced = await applyMemoryCoalesce("preceding_prefix_changed", loreDelta);
                                if (coalesced) {
                                    return coalesced;
                                }
                            }
                            if (!appliedLoreDelta && loreDelta !== 0) {
                                const retrimmed = await applyMemoryRetrim(loreDelta);
                                if (retrimmed) {
                                    return retrimmed;
                                }
                            }
                        }
                    }
                    pushPrompts(unformated.lorebook);
                    break;
                }
                case "chat": {
                    if (dynamicOptions && !emittedHistory) {
                        const failed = await settleDynamic();
                        if (failed) {
                            return failed;
                        }
                    }
                    const { start, end } = chatRange(card);
                    if (start >= end) {
                        break;
                    }
                    const asSystem = !!(
                        usingPromptTemplate &&
                        db.promptSettings.sendChatAsSystem &&
                        !card.chatAsOriginalOnSystem
                    );
                    const key = JSON.stringify([start, end, asSystem]);
                    let chats = historySlices.get(key);
                    if (!chats) {
                        chats = unformated.chats.slice(start, end);
                        if (asSystem) {
                            // Conversion mutates entries. Keep originals for cards that request original roles.
                            chats = chats.map((original) => {
                                // Implicit prefix entries are already system messages and keep their identity.
                                if (implicitPrefix.has(original)) return original;
                                const cached = systemizedEntries.get(original);
                                if (cached) return cached;
                                const [copy] = systemizeChat([copyHistoryEntry(original)]);
                                // The generated speaker label must not count as a caption for the current send.
                                if (
                                    original === lastHistory &&
                                    original === latestUserHistory &&
                                    !original.content.trim() &&
                                    original.multimodals?.some(
                                        (media) => media.type === "audio" || media.type === "video",
                                    )
                                ) {
                                    (copy.attr ??= []).push("mediaOnlyUserTurn");
                                }
                                systemizedEntries.set(original, copy);
                                const source = sourceOf.get(original);
                                if (source) sourceOf.set(copy, source);
                                if (memoryEntries.has(original)) memoryEntries.add(copy);
                                if (prefixMemoryEntries.has(original)) prefixMemoryEntries.add(copy);
                                if (longTermMemoryEntries.has(original)) longTermMemoryEntries.add(copy);
                                if (protectedEntries.has(original)) protectedEntries.add(copy);
                                if (bufferedCoveredEntries.has(original)) bufferedCoveredEntries.add(copy);
                                return copy;
                            });
                        }
                        historySlices.set(key, chats);
                    }
                    if (implicitPrefix.size > 0) {
                        chats = chats.filter((chat) => {
                            if (!implicitPrefix.has(chat)) return true;
                            if (emittedPrefix.has(chat)) return false;
                            emittedPrefix.add(chat);
                            return true;
                        });
                    }
                    pushPrompts(chats, "history");
                    if (chats.some((chat) => !blankEntry(chat))) {
                        emittedHistory = true;
                    }
                    break;
                }
                case "memory": {
                    if (!checkedMemoryPrefix && templateCoordinatedExplicitMemory && !emittedHistory) {
                        checkedMemoryPrefix = true;
                        const memPrefix = prefixHashBeforeCard(memories, "memory");
                        memoryPrecedingPrefixHash = memPrefix;
                        if (
                            memoryPrevious?.precedingPrefixHash !== undefined &&
                            memoryPrevious.precedingPrefixHash !== memPrefix
                        ) {
                            if (memoryBeforeLore) {
                                memoryPrefixChanged = true;
                                const coalesced = await applyMemoryCoalesce("preceding_prefix_changed");
                                if (coalesced) {
                                    return coalesced;
                                }
                                memoryPrecedingPrefixHash = prefixHashBeforeCard(memories, "memory");
                            } else if (loreBeforeMemory) {
                                const coalesced = await applyMemoryCoalesce("intervening_prefix_changed");
                                if (coalesced) {
                                    return coalesced;
                                }
                                memoryPrecedingPrefixHash = prefixHashBeforeCard(memories, "memory");
                            }
                        }
                    }
                    const pmt = clone(memories);
                    for (let i = 0; i < pmt.length; i++) {
                        memoryEntries.add(pmt[i]);
                        if (prefixMemoryEntries.has(memories[i])) {
                            prefixMemoryEntries.add(pmt[i]);
                        }
                        if (longTermMemoryEntries.has(memories[i])) {
                            longTermMemoryEntries.add(pmt[i]);
                        }
                    }
                    applyPromptBlockRole(pmt, card.role2);
                    innerFormat(pmt, card, false, (content) => content);
                    pushPrompts(pmt, "memory");
                    break;
                }
            }
        }
        if (implicitPrefix.size > 0) {
            let next = formated.find((entry) => entrySections.get(entry) === "history");
            // Walk backward from history, or from the `dynamic` card's place when that comes first, and
            // repair any missing or misplaced tier. Valid placements keep their position relative to
            // intervening template cards and their cache markers.
            for (const entry of [...implicitPrefix].reverse()) {
                const existing = formated.indexOf(entry);
                const limit = Math.min(next ? formated.indexOf(next) : formated.length, dynamicAt ?? formated.length);
                if (existing === -1 || existing >= limit) {
                    if (existing !== -1) {
                        formated.splice(existing, 1);
                        shiftDynamic(existing, -1);
                    }
                    const earlierPrefix = formated.findLastIndex(
                        (chat, index) => index < limit && implicitPrefix.has(chat),
                    );
                    const insertAt =
                        earlierPrefix !== -1 ? earlierPrefix + 1 : next || dynamicAt !== null ? limit : formated.length;
                    entrySections.set(entry, "memory");
                    formated.splice(insertAt, 0, entry);
                    shiftDynamic(insertAt, 1);
                }
                next = entry;
            }
        }
    } else {
        for (let i = 0; i < formatOrder.length; i++) {
            const cha = unformated[formatOrder[i] as keyof typeof unformated];
            pushPrompts(cha, formatOrder[i] === "chats" || formatOrder[i] === "lastChat" ? "history" : "static");
        }
    }

    formated = formated.map((v) => {
        v.content = v.content.trim();
        return v;
    });

    if (promptText) {
        promptBodyformatedForChatStore = promptBodyformatedForChatStore.map((v) => {
            v.content = v.content.trim();
            return v;
        });
    }

    if (currentChar.depth_prompt && currentChar.depth_prompt.prompt && currentChar.depth_prompt.prompt.length > 0) {
        const depthPrompt = currentChar.depth_prompt;
        const entry: OpenAIChat = {
            role: "system",
            content: parse(depthPrompt.prompt, { chatRef: chatTarget, chara: currentChar }),
        };
        entrySections.set(entry, "static");
        // Counted from the end of the prompt without the dynamic text; on the `dynamic` card's place it
        // goes in front of that text.
        formated.splice(formated.length - depthPrompt.depth, 0, entry);
        shiftDynamic(formated.indexOf(entry), 1);
    }

    if (dynamicAt !== null) {
        for (let i = 0; i < dynamicAt; i++) {
            preDynamicEntries.add(formated[i]);
        }
    }

    /** Whether the final token check keeps `chat` for its history: a system merge or a hook's copy can carry it too. */
    const holdsKeptHistory = (chat: OpenAIChat) =>
        keptHistory.includes(chat) ||
        provenanceOf(chat)?.sources.some((source) => keptHistorySources.includes(source)) === true;

    const assembledFront =
        dynamicOptions && dynamicAt !== null ? assembledFrontHash(formated.slice(0, dynamicAt)) : undefined;
    // The card's texts no longer change, and only hooks and the final token check can still change the front.
    await planDynamic(committedFront !== undefined && assembledFront !== committedFront.assembled);
    let reserved: { toolSchemaTokens: number; interceptionTokens: number } | undefined;
    /** Counts what the request layer adds after assembly, apart from the prompt, once. */
    const countReserved = async () => {
        if (!reserved) {
            const toolSchemaTokens = host.toolSchemaTokens ? await host.toolSchemaTokens() : 0;
            host.fence();
            let interceptionTokens = 0;
            for (const chat of host.insertedMessages ?? []) {
                interceptionTokens += await tokenizeChat(chat);
            }
            reserved = { toolSchemaTokens, interceptionTokens };
        }
        return reserved;
    };
    if (dynamicPlacement) {
        // A section the final token check could not send is given up here, so that hooks are shown, and can
        // change, the text that is sent. That check still knows better what they made of the prompt.
        const { toolSchemaTokens, interceptionTokens } = await countReserved();
        let fixed = db.maxResponse + toolSchemaTokens + interceptionTokens;
        for (const chat of formated) {
            if (!keptEntry(chat) || (chat.removable && !holdsKeptHistory(chat))) continue;
            fixed += await tokenizeChat(
                memoryEntries.has(chat) ? { ...chat, content: stripCardItemTags(chat.content) } : chat,
            );
        }
        const fits = () => fixed + (dynamicPlacement?.tokens ?? 0) <= maxContextTokens;
        let shrunk = true;
        while (shrunk && !fits()) {
            shrunk = await shrinkDynamic();
        }
    }
    if (trimLedger) {
        trimLedger.headroom -= dynamicExtra - trimmedExtra;
    }
    /**
     * What the first `dynamic` card sends, in order, with what each entry carries: the section and the current
     * point, or without a section mid-term memory, the lore tail (no memory provenance) and volatile memory.
     */
    const dynamicEntries = (): OpenAIChat[] => {
        if (!dynamicPlacement) {
            const own: OpenAIChat[] = [];
            for (const chat of [memoryMidTerm, lorePlaced?.tail, memoryVolatile]) {
                if (!chat) continue;
                own.push(chat);
                entrySections.set(chat, "volatile");
                if (chat !== lorePlaced?.tail) {
                    memoryEntries.add(chat);
                    (chat === memoryMidTerm ? midTermMemoryEntries : volatileMemoryEntries).add(chat);
                }
            }
            return own;
        }
        const { entries, currentPoint } = dynamicPlacement;
        for (const { chat, memory, ongoing } of entries) {
            entrySections.set(chat, "volatile");
            if (memory) {
                memoryEntries.add(chat);
                (ongoing ? midTermMemoryEntries : volatileMemoryEntries).add(chat);
            }
        }
        if (currentPoint) {
            entrySections.set(currentPoint.chat, "volatile");
            memoryEntries.add(currentPoint.chat);
            volatileMemoryEntries.add(currentPoint.chat);
        }
        return [...entries.map(({ chat }) => chat), ...(currentPoint ? [currentPoint.chat] : [])];
    };
    if (dynamicAt !== null) {
        formated.splice(dynamicAt, 0, ...dynamicEntries());
    }

    const beforeEdit = formated.map((chat) => {
        const provenance = provenanceOf(chat);
        return {
            chat,
            memo: chat.memo,
            signature: entrySignature(chat),
            provenance: provenance ? { ...provenance, sources: provenance.sources.slice() } : null,
            section: entrySections.get(chat),
            prefixMemory: prefixMemoryEntries.has(chat),
            longTermMemory: longTermMemoryEntries.has(chat),
            midTermMemory: midTermMemoryEntries.has(chat),
            volatileMemory: volatileMemoryEntries.has(chat),
            preDynamic: preDynamicEntries.has(chat),
            bufferedCovered: bufferedCoveredEntries.has(chat),
        };
    });
    // With protected entries, an entry `editRequest` returns stays removable only when it is one the
    // prompt marked removable (the same role, text, and media, never shared with an entry that was not
    // removable): a changed, new, or ambiguous entry is not. Hooks can write to the entries, so this
    // reads them first.
    const removableBefore = protectedEntries.size > 0 ? removableEntries(beforeEdit) : null;
    formated = await host.runEditRequest(formated);
    host.fence();
    // An unchanged list keeps its sources. Otherwise trace identities and message ids before
    // signatures, using the captured provenance so writes cannot affect later matches.
    let attributionExact =
        formated.length === beforeEdit.length &&
        formated.every(
            (chat, i) =>
                chat === beforeEdit[i].chat &&
                chat.memo === beforeEdit[i].memo &&
                sameEntrySignature(chat, beforeEdit[i].signature),
        );
    if (!attributionExact) {
        midTermMemoryEntries.clear();
        volatileMemoryEntries.clear();
        preDynamicEntries.clear();
        traceEditedEntries(
            formated,
            beforeEdit,
            mergedProvenance,
            messageSourceById,
            entrySections,
            prefixMemoryEntries,
            longTermMemoryEntries,
            midTermMemoryEntries,
            volatileMemoryEntries,
            preDynamicEntries,
            bufferedCoveredEntries,
            bufferedCoveredSources,
        );
    }
    if (removableBefore) {
        for (const chat of formated) {
            if (chat?.removable && !removableBefore.take(removableIdentity(entrySignature(chat)))) {
                delete chat.removable;
            }
        }
    }

    if (promptText) {
        // Store the card bodies before editRequest: its hooks have persistent effects and must run
        // once per request regardless of prompt capture.
        promptInfo.promptText = promptBodyformatedForChatStore;
    }

    // Track prefix-memory entries whose content survived editRequest verbatim (before tag stripping)
    // so placement state never commits items/fragments modified or removed by hooks or templates.
    const untouchedPrefixEntries = new Set<OpenAIChat>();
    if (memoryPlacement) {
        const beforePrefixSignatures = beforeEdit.filter((entry) => entry.prefixMemory);
        for (const chat of formated) {
            if (
                beforePrefixSignatures.some(
                    (before) =>
                        (chat === before.chat &&
                            chat.memo === before.memo &&
                            sameEntrySignature(chat, before.signature)) ||
                        sameEntrySignature(chat, before.signature),
                )
            ) {
                untouchedPrefixEntries.add(chat);
            }
        }
    }

    // The model never reads the item tags: note the entries that hold each, then count and send without them.
    const taggedEntries = memoryRun?.manifest ? takeItemTags(memoryRun.manifest, formated) : null;

    const { toolSchemaTokens, interceptionTokens } = await countReserved();
    /** What the request adds to the assembled prompt: the offered schemas and the inserted messages. */
    const reservedTokens = toolSchemaTokens + interceptionTokens;
    // Recount the final prompt and record removals for Structured Memory's gap report.
    /** Each entry's count in the recheck, before any removal. */
    const recheckTokens = new Map<OpenAIChat, number>();
    const recheckCleared = new Set<OpenAIChat>();
    const recheckClearedBuffered = new Set<OpenAIChat>();
    // OpenAI image support depends on the role after request formatting. Keep the assembled
    // role intact for the request, which still has to apply the system content replacement.
    const rewriteSystemImages =
        modelinfo.flags.includes(LLMFlags.hasImageInput) &&
        !modelinfo.flags.includes(LLMFlags.hasFullSystemPrompt) &&
        openAIImageAdapter(imageTokenModel(modelinfo, db).format) &&
        formated.some((chat) => chat.role === "system" && chat.multimodals?.some((media) => media.type === "image"));
    const replacement = db.systemRoleReplacement || "user";
    /** What `reformater` takes off the count of the prompt as it is now (`leadingSystemImageDiscount`). */
    const newLeadingDiscount = () =>
        rewriteSystemImages && modelinfo.flags.includes(LLMFlags.hasFirstSystemPrompt)
            ? leadingSystemImageDiscount(
                  formated,
                  interceptionMessages(db.requestInterceptions, "model").start,
                  tokenizer,
                  replacement,
              )
            : undefined;
    for (const chat of formated) {
        const tokens = await tokenizeChat(
            rewriteSystemImages && chat.role === "system" && chat.multimodals?.length
                ? { ...chat, role: replacement }
                : chat,
        );
        recheckTokens.set(chat, tokens);
    }
    // Keep the response reservation, the offered schemas, and the messages the request layer
    // inserts free. This also frees HypaV2's legacy response reservation, which earlier counts
    // omit (its last two chats are protected).
    const promptBudget = maxContextTokens - db.maxResponse - reservedTokens;
    /** The history a pass took out of the prompt, with what it held, and whether the rest fits. */
    type HistoryCut = {
        /** The prompt did not fit as it was, so its blank entries go too and are not counted. */
        needed: boolean;
        cleared: Map<OpenAIChat, Pick<OpenAIChat, "content" | "multimodals">>;
        clearedBuffered: OpenAIChat[];
        inputTokens: number;
        discount: number;
        fits: boolean;
    };
    /**
     * Empties removable history entries until the prompt fits: covered buffered entries oldest first, then
     * uncovered history. `restoreHistory` puts them back, for another pass over another section.
     */
    const cutHistory = (): HistoryCut => {
        const leadingDiscount = newLeadingDiscount();
        const cut: HistoryCut = {
            needed: false,
            cleared: new Map(),
            clearedBuffered: [],
            inputTokens: formated.reduce((sum, chat) => sum + recheckTokens.get(chat)!, 0),
            discount: leadingDiscount?.(false) ?? 0,
            fits: true,
        };
        const over = () => cut.inputTokens - cut.discount > promptBudget;
        if (!over()) {
            return cut;
        }
        // Overlapping ranges can share an entry: clearing it removes every occurrence from the prompt.
        const occurrences = new Map<OpenAIChat, number>();
        cut.needed = true;
        cut.inputTokens = 0;
        for (const chat of formated) {
            if (!keptEntry(chat)) continue;
            occurrences.set(chat, (occurrences.get(chat) ?? 0) + 1);
            cut.inputTokens += recheckTokens.get(chat)!;
        }
        cut.discount = leadingDiscount?.(true) ?? 0;
        for (const buffered of bufferedCoveredEntries.size > 0 ? [true, false] : [false]) {
            for (const chat of formated) {
                if (!over()) {
                    return cut;
                }
                if (
                    !chat.removable ||
                    !keptEntry(chat) ||
                    (buffered && !bufferedCoveredEntries.has(chat)) ||
                    holdsKeptHistory(chat)
                ) {
                    continue;
                }
                cut.cleared.set(chat, { content: chat.content, multimodals: chat.multimodals });
                if (bufferedCoveredEntries.has(chat)) {
                    cut.clearedBuffered.push(chat);
                }
                chat.content = "";
                delete chat.multimodals;
                cut.inputTokens -= recheckTokens.get(chat)! * occurrences.get(chat)!;
                cut.discount = leadingDiscount?.(true, chat) ?? 0;
            }
        }
        cut.fits = !over();
        return cut;
    };
    const restoreHistory = ({ cleared }: HistoryCut) => {
        for (const [chat, { content, multimodals }] of cleared) {
            chat.content = content;
            if (multimodals) chat.multimodals = multimodals;
        }
    };

    // Only the hooks' prompt and this count know what is sent in front of the section, and what room the
    // tool schemas and the inserted messages leave. The section is still exchanged where it stands, unless a
    // hook changed it: then the hook's text stays.
    type StandingDynamic = {
        entries: OpenAIChat[];
        /** The current point, wherever a hook moved it. */
        point?: OpenAIChat;
        /** A hook changed or removed the current point, which is left at that. */
        pointChanged: boolean;
        /** How many entries follow, which tells where a card stands that sends nothing. */
        following: number;
    };
    /** What the `dynamic` card sent as it stands in the prompt; null when a hook changed the section. */
    let standing: StandingDynamic | null = null;
    if (dynamicPlacement) {
        const { plan, currentPoint } = dynamicPlacement;
        const { held, at } = findDynamicEntries(plan.entries, formated);
        const point =
            currentPoint &&
            findDynamicEntries([{ role: "system", content: currentPoint.chat.content }], formated).held[0];
        if (plan.entries.length > 0 ? at !== -1 : point || !currentPoint) {
            standing = {
                entries: held.flatMap((chat) => chat ?? []),
                point,
                pointChanged: currentPoint !== undefined && !point,
                following: beforeEdit.length - dynamicAt! - plan.entries.length,
            };
        }
    }
    /** Where the section starts, or would. */
    const sectionStart = () => {
        const { entries, point, following } = standing!;
        const first = entries[0] ?? point;
        return first ? formated.indexOf(first) : Math.max(0, formated.length - following);
    };
    /** Puts what the `dynamic` card sends as planned now in the place of what stands there. */
    const exchangeDynamic = async (): Promise<void> => {
        const { entries, point, pointChanged } = standing!;
        const next = dynamicEntries();
        const nextPoint = dynamicPlacement?.currentPoint?.chat;
        // A current point both have stays the entry it was, or what a hook made of it.
        const keepsPoint = pointChanged || (point !== undefined && nextPoint !== undefined);
        const placed = keepsPoint ? next.filter((chat) => chat !== nextPoint) : next;
        const gone = new Set(point && !keepsPoint ? [...entries, point] : entries);
        const at = sectionStart();
        const stays = (chat: OpenAIChat) => !gone.has(chat);
        const following = formated.slice(at).filter(stays);
        formated = [...formated.slice(0, at).filter(stays), ...placed, ...following];
        let freed = 0;
        for (const chat of gone) {
            freed += recheckTokens.get(chat)!;
            recheckTokens.delete(chat);
            midTermMemoryEntries.delete(chat);
            volatileMemoryEntries.delete(chat);
        }
        if (taggedEntries) {
            for (const [tag, holders] of takeItemTags(memoryRun!.manifest!, placed)) {
                taggedEntries.get(tag)!.push(...holders);
            }
        }
        for (const chat of placed) {
            const tokens = await tokenizeChat(chat);
            freed -= tokens;
            recheckTokens.set(chat, tokens);
        }
        if (trimLedger) {
            trimLedger.headroom += freed;
        }
        standing = dynamicPlacement
            ? {
                  entries: dynamicPlacement.entries.map(({ chat }) => chat),
                  point: keepsPoint ? point : nextPoint,
                  pointChanged,
                  following: following.length,
              }
            : null;
    };
    /** The hash of what is sent in front of the section, without the history a pass emptied. */
    const sentFrontHash = () => dynamicFrontHash(formated.slice(0, sectionStart()).filter(keptEntry));

    let cut: HistoryCut;
    if (standing && committedFront) {
        const wholeFront = sentFrontHash();
        cut = cutHistory();
        const reason = (dynamicPlacement as DynamicPlacement).plan.reason;
        if (reason === "prefixChanged" && (wholeFront === committedFront.sent || cut.cleared.size > 0)) {
            // Assembly expected another front than the last send's, and hooks or this count may have undone that.
            restoreHistory(cut);
            await planDynamic(false);
            await exchangeDynamic();
            cut = cutHistory();
        }
        if (continuesSection(dynamicPlacement!) && sentFrontHash() !== committedFront.sent) {
            // No provider still has what follows a changed front. A front that only this count shortens is
            // shortened less by a compacted section.
            restoreHistory(cut);
            if (wholeFront !== committedFront.sent) {
                await planDynamic(true);
                await exchangeDynamic();
            } else if (await compactDynamic()) {
                await exchangeDynamic();
            }
            cut = cutHistory();
            const { plan } = dynamicPlacement!;
            if (plan.reason === "prefixChanged" && sentFrontHash() === committedFront.sent) {
                // The front is the last send's after all: only the update it had no room for would have changed it.
                dynamicPlacement = { ...dynamicPlacement!, plan: { ...plan, reason: "context" } };
            }
        }
    } else {
        cut = cutHistory();
    }
    // The card's own text says the current point too, so it cannot stand beside a hook's.
    while (!cut.fits && standing && (await (standing.pointChanged ? compactDynamic() : shrinkDynamic()))) {
        restoreHistory(cut);
        await exchangeDynamic();
        cut = cutHistory();
    }
    let { inputTokens } = cut;
    const { discount } = cut;
    if (!cut.fits) {
        return {
            type: "error",
            error:
                TOO_MUCH_TOKEN +
                "\n\nAt token rechecking. Required Tokens: " +
                (inputTokens - discount + reservedTokens + db.maxResponse),
        };
    }
    let recheckUntraced = false;
    for (const chat of cut.cleared.keys()) {
        const provenance = provenanceOf(chat);
        if (!provenance || provenance.untraced) {
            attributionExact = false;
            recheckUntraced = true;
        }
        recheckCleared.add(chat);
    }
    for (const chat of cut.clearedBuffered) {
        recheckClearedBuffered.add(chat);
    }
    const sentFront = standing?.entries.length ? sentFrontHash() : undefined;
    if (cut.needed) {
        formated = formated.filter(keptEntry);
    }
    /** The dynamic section's entries with memory in the final prompt, and the current point. */
    const dynamicMemory: OpenAIChat[] = [];
    let dynamicSection: DynamicSection | undefined;
    /** The entries of the section this send hands over to commit, as the prompt holds them: its base, then its updates. */
    let dynamicSectionHeld: OpenAIChat[] = [];
    let dynamicReport: ContextReport["dynamicSection"];
    let dynamicCommit: DynamicCommitExtras | undefined;
    if (dynamicPlacement) {
        const { plan, entries, currentPoint, tags, unshownTags, loreTokens } = dynamicPlacement;
        const { held } = findDynamicEntries(plan.entries, formated);
        // A hook that changed, moved apart or removed an entry sent another text than the plan's, and a
        // section is continued only from what was sent.
        if (sentFront !== undefined) {
            dynamicSection = { ...plan.section, front: { assembled: assembledFront!, sent: sentFront } };
            dynamicSectionHeld = held.flatMap((chat) => chat ?? []);
        }
        if (sentFront !== undefined || plan.entries.length === 0) {
            dynamicReport = await reportDynamicSection(dynamicPlacement, dynamicOptions!, countTextTokens);
        }
        if (dynamicSection) {
            dynamicCommit = { expired: plan.expired };
            if (dynamicReport) {
                const { patches, itemChanges, baseTokens, patchTokens, staleTokens } = dynamicReport;
                const sent = { patches, itemChanges, baseTokens, patchTokens, staleTokens };
                dynamicCommit.compaction = {
                    section: plan.compacted,
                    sent,
                    compacted:
                        plan.compacted === plan.section
                            ? sent
                            : await measureDynamicSection(plan.compacted, countTextTokens),
                    offLoreTokens: plan.compacted === plan.section ? 0 : (dynamicReport.offLoreTokens ?? 0),
                    cacheTtlMs: dynamicReport.cacheTtlMs ?? 0,
                };
            }
        }
        for (const [tag, indexes] of tags) {
            const holders = indexes.flatMap((index) => held[index] ?? []);
            // A record is there only with everything of it the section shows.
            if (taggedEntries && holders.length === indexes.length) {
                taggedEntries.set(tag, [...(taggedEntries.get(tag) ?? []), ...holders]);
            }
        }
        dynamicMemory.push(...entries.flatMap(({ memory }, index) => (memory && held[index]) || []));
        const point = currentPoint && formated.find(({ content }) => content === currentPoint.chat.content);
        if (point) {
            dynamicMemory.push(point);
        }
        if (structuredSelection && unshownTags.size > 0) {
            memoryRun = { ...memoryRun!, manifest: manifestOf(selectionWithoutTags(structuredSelection, unshownTags)) };
        }
        addSection("lorebook", loreTokens - (lorePlaced?.tailTokens ?? 0));
    }
    const memoryTagHolders =
        memoryRun?.manifest && taggedEntries ? itemTagHolders(memoryRun.manifest, taggedEntries) : null;
    if (memoryPlacement) {
        const keptFinal = new Set(formated);
        let nextPrefixItems = memoryPlacement.prefixItems;
        if (!memoryRun?.manifest || !memoryTagHolders) {
            nextPrefixItems = [];
        } else {
            const survivingWhole = new Set<string>();
            const survivingFragments = new Set<string>();
            for (let i = 0; i < memoryRun.manifest.items.length; i++) {
                const item = memoryRun.manifest.items[i];
                const holder = memoryTagHolders[i];
                if (!holder) continue;
                if (holder.kind === "whole") {
                    if (holder.entries.some((chat) => keptFinal.has(chat) && untouchedPrefixEntries.has(chat))) {
                        survivingWhole.add(`${item.lane}:${item.id}`);
                    }
                } else {
                    for (const fragment of holder.fragments) {
                        if (fragment.entries.some((chat) => keptFinal.has(chat) && untouchedPrefixEntries.has(chat))) {
                            survivingFragments.add(`${item.lane}:${item.id}#${fragment.key}`);
                        }
                    }
                }
            }
            nextPrefixItems = memoryPlacement.prefixItems.filter((prevItem) =>
                prevItem.fragment !== undefined
                    ? survivingFragments.has(`${prevItem.lane}:${prevItem.id}#${prevItem.fragment}`)
                    : survivingWhole.has(`${prevItem.lane}:${prevItem.id}`),
            );
        }
        const nextPrefixTokens = nextPrefixItems.reduce((sum, item) => sum + item.tokens, 0);
        const nextPrefixFlowCount = nextPrefixItems.filter(
            (item) => item.lane === "flow" && item.reason === "timeline",
        ).length;

        const rawAttributionKnown =
            !recheckUntraced &&
            formated.every((chat) => {
                const provenance = provenanceOf(chat);
                return !provenance?.untraced;
            });
        let anchor: string | undefined;
        let survivingBufferedTokens = 0;
        if (rawAttributionKnown) {
            const keptFinalSources = new Set<ContextSource>();
            for (const chat of formated) {
                const provenance = provenanceOf(chat);
                if (!provenance) continue;
                for (const source of provenance.sources) {
                    keptFinalSources.add(source);
                }
            }
            let foundKept = false;
            for (let i = historySources.length - 1; i >= 0; i--) {
                const source = historySources[i];
                if (source.empty) {
                    continue;
                }
                if (keptFinalSources.has(source)) {
                    foundKept = true;
                    const id = source.kind === "greeting" ? RAW_BUFFER_GREETING_ANCHOR : source.id;
                    if (id !== undefined) {
                        anchor = id;
                    }
                    continue;
                }
                if (foundKept) {
                    break;
                }
            }
            for (const source of bufferedCoveredSources) {
                if (keptFinalSources.has(source)) {
                    survivingBufferedTokens += source.tokens;
                }
            }
        }
        const {
            rawBufferAnchorId: _prevAnchor,
            maxSeenPrefixFlowOrder: prevMaxOrder,
            maxSeenPrefixFlowId: prevMaxId,
            seenPrefixFlowCount: prevSeenCount,
            seenPrefixFlowIds: prevSeenIds,
            precedingPrefixHash: _prevPrecedingPrefixHash,
            ...restPlacement
        } = memoryPlacement;
        memoryPlacement = {
            ...restPlacement,
            prefixItems: nextPrefixItems,
            prefixTokens: nextPrefixTokens,
            prefixFlowCount: nextPrefixFlowCount,
            ...(nextPrefixItems.length > 0 && prevMaxOrder !== undefined
                ? { maxSeenPrefixFlowOrder: prevMaxOrder }
                : {}),
            ...(nextPrefixItems.length > 0 && prevMaxId !== undefined ? { maxSeenPrefixFlowId: prevMaxId } : {}),
            ...(nextPrefixItems.length > 0 && prevSeenCount !== undefined
                ? { seenPrefixFlowCount: prevSeenCount }
                : {}),
            ...(nextPrefixItems.length > 0 && prevSeenIds !== undefined ? { seenPrefixFlowIds: prevSeenIds } : {}),
            ...(anchor !== undefined ? { rawBufferAnchorId: anchor } : {}),
            rawBufferTokens: survivingBufferedTokens,
            ...(memoryPrecedingPrefixHash !== undefined ? { precedingPrefixHash: memoryPrecedingPrefixHash } : {}),
        };
    }
    inputTokens -= discount;

    if (automaticCachePoints) {
        const occurrences = new Map<OpenAIChat, number>();
        for (const chat of formated) {
            occurrences.set(chat, (occurrences.get(chat) ?? 0) + 1);
        }
        const sectionOf = (chat: OpenAIChat) => {
            const section = entrySections.get(chat);
            if (section) return section;
            const provenance = provenanceOf(chat);
            return provenance && !provenance.memory && provenance.sources.length > 0 ? "history" : undefined;
        };
        const eligible = (chat: OpenAIChat) => occurrences.get(chat) === 1 && !blankEntry(chat);
        const volatileIndex = formated.findIndex((chat) => sectionOf(chat) === "volatile");
        const dynamicLimit =
            dynamicAt === null
                ? formated.length
                : volatileIndex !== -1
                  ? volatileIndex
                  : formated.findLastIndex((chat) => preDynamicEntries.has(chat)) + 1;

        let anchor: OpenAIChat | undefined;
        let firstNonStaticIndex = dynamicLimit;
        for (let i = 0; i < dynamicLimit; i++) {
            const chat = formated[i];
            if (sectionOf(chat) !== "static") {
                firstNonStaticIndex = i;
                break;
            }
            anchor = chat;
        }
        const staticMarked = Boolean(anchor && eligible(anchor));
        if (staticMarked) anchor!.cachePoint = true;

        const firstHistoryIndex = formated.findIndex(
            (chat, index) => index < dynamicLimit && sectionOf(chat) === "history",
        );
        const prefixLimit = firstHistoryIndex === -1 ? dynamicLimit : firstHistoryIndex;
        let longTermAnchor: OpenAIChat | undefined;
        let memoryAnchor: OpenAIChat | undefined;
        for (let i = 0; i < prefixLimit; i++) {
            const chat = formated[i];
            if (!chat.cachePoint && prefixMemoryEntries.has(chat) && eligible(chat)) {
                memoryAnchor = chat;
                if (longTermMemoryEntries.has(chat)) {
                    longTermAnchor = chat;
                }
            }
        }
        const chosenMemoryAnchor = longTermAnchor ?? memoryAnchor;
        if (chosenMemoryAnchor) chosenMemoryAnchor.cachePoint = true;

        let postPrefixStaticAnchor: OpenAIChat | undefined;
        if (dynamicAt !== null) {
            for (let i = firstNonStaticIndex; i < prefixLimit; i++) {
                const chat = formated[i];
                if (sectionOf(chat) === "static" && !chat.cachePoint && eligible(chat)) {
                    postPrefixStaticAnchor = chat;
                }
            }
            if (postPrefixStaticAnchor) postPrefixStaticAnchor.cachePoint = true;
        }

        // The section stands as sent until it is compacted, and a send adds at most one update behind it, so a
        // marker on its end lets the next send read everything up to there again. The current point and the
        // history behind it change every turn and stay unmarked. Where history in front of the card grows with
        // every turn, each send composes the section anew: no later send reads it, and the history keeps the markers.
        const dynamicSectionEnd = dynamicSectionHeld.at(-1);
        const sectionEnd =
            dynamicSectionEnd &&
            !historyRangeGrowsInFront &&
            !dynamicSectionEnd.cachePoint &&
            eligible(dynamicSectionEnd)
                ? dynamicSectionEnd
                : undefined;
        if (sectionEnd) sectionEnd.cachePoint = true;

        // At most three markers stand in front of the section's own, so the four a provider allows hold them all.
        const prefixMarkers =
            (staticMarked ? 1 : 0) +
            (chosenMemoryAnchor ? 1 : 0) +
            (postPrefixStaticAnchor ? 1 : 0) +
            (sectionEnd ? 1 : 0);
        const historyLimit = Math.min(3, Math.max(0, 4 - prefixMarkers));
        const history = formated
            .slice(0, dynamicLimit)
            .filter((chat) => sectionOf(chat) === "history" && !chat.cachePoint && eligible(chat));
        const historyMarked = historyLimit > 0 ? history.slice(-historyLimit) : [];
        for (const chat of historyMarked) chat.cachePoint = true;

        if (sectionEnd) {
            // The marker moves on with every update, and an entry it leaves must read as it did under it.
            for (const chat of dynamicSectionHeld) chat.cacheBlock = true;
            // A request-wide marker or a tool round leaves fewer than four places. Long-term memory, the lorebook
            // card and the section's end keep theirs: history in front of the card gives way first, then the
            // leading static text where a later marker of the front still covers it.
            for (const chat of historyMarked) chat.cacheYield = true;
            if (staticMarked && (chosenMemoryAnchor || postPrefixStaticAnchor)) anchor!.cacheYield = true;
        }
    }

    /** Why the snapshot's card was rebuilt on this send; none for a reuse and for the other placements. */
    const loreRebuildReason = lorePlaced?.snapshot ? loreCacheReason(lorePlaced.snapshot.reasons) : undefined;
    // The snapshot is complete once the format pass reached the card and hashed what precedes it.
    const nextLoreSnapshot: LoreSnapshotNext | null =
        lorePlaced?.snapshot && lorePlaced.snapshot.prefix !== null
            ? {
                  ...lorePlaced.snapshot.next,
                  prefix: lorePlaced.snapshot.prefix,
                  cardHash: loreCardHash(lorePlaced.card),
              }
            : null;

    // estimate tokens
    let outputTokens = db.maxResponse;
    if (inputTokens + reservedTokens + outputTokens > maxContextTokens) {
        outputTokens = maxContextTokens - inputTokens - reservedTokens;
    }
    const generationInfo: MessageGenerationInfo = {
        model: getGenerationModelString(db),
        generationId: input.generationId,
        inputTokens: inputTokens,
        outputTokens: outputTokens,
        maxContext: maxContextTokens,
        context: buildContextReport({
            db,
            input,
            inputTokens,
            toolSchemaTokens,
            interceptionTokens,
            maxContextTokens,
            formated,
            provenanceOf,
            recheckTokens,
            recheckCleared,
            recheckClearedBuffered,
            bufferedCoveredSources,
            attributionExact,
            sectionTokens,
            historySources,
            assembledSources,
            sourceOf,
            messageSourceById,
            marker,
            trimLedger,
            memoryRun,
            memoryTagHolders,
            hadMemoryEntries: memoryEntries.size > 0,
            entrySections,
            midTermMemoryEntries,
            volatileMemoryEntries,
            memoryMidTermPlaced: dynamicPlacement
                ? dynamicPlacement.entries.filter(({ memory, ongoing }) => memory && ongoing).length
                : Number(memoryMidTerm !== null && dynamicAt !== null),
            memoryVolatilePlaced: dynamicPlacement
                ? dynamicPlacement.entries.filter(({ memory, ongoing }) => memory && !ongoing).length +
                  Number(dynamicPlacement.currentPoint !== undefined)
                : Number(memoryVolatile !== null && dynamicAt !== null),
            dynamicLoreTokens: new Map(
                dynamicPlacement?.entries.map(({ chat, loreTokens }) => [chat.content, loreTokens]),
            ),
            survivingPrefixCount: memoryPlacement?.prefixItems.length ?? 0,
            lore: lorepmt,
            ...(lorePlaced
                ? {
                      loreCache: {
                          mode: lorePlaced.mode,
                          card: lorePlaced.cardTokens,
                          retained: lorePlaced.retainedTokens,
                          tail: dynamicPlacement ? dynamicPlacement.loreTokens : lorePlaced.tailTokens,
                          ...(loreRebuildReason ? { reason: loreRebuildReason } : {}),
                      },
                  }
                : {}),
            ...(dynamicReport ? { dynamicSection: dynamicReport } : {}),
            tokenScope: host.tokenScope,
            historyDigest: assembledDigest,
        }),
        stageTiming: {
            stage1: input.stageTimings.stage1Duration,
            stage2: input.stageTimings.stage2Duration,
            stage3: 0,
            stage4: 0,
        },
        ...(memoryReceipt ? { memory: memoryReceipt } : {}),
    };

    const memoryBlock = memoryTagHolders ? heldEntryIndexes(memoryTagHolders, formated, dynamicMemory) : null;
    return {
        type: "prompt",
        formated,
        biases,
        generationInfo,
        promptInfo,
        ...(memoryBlock ? { memoryBlock } : {}),
        ...(memoryTask ? { memoryTask } : {}),
        ...(memoryVectorWarm ? { memoryVectorWarm } : {}),
        ...(memoryPlacement ? { memoryPlacement } : {}),
        ...(nextLoreSnapshot ? { lorePlacement: nextLoreSnapshot } : {}),
        ...(dynamicSection ? { dynamicSection } : {}),
        ...(dynamicCommit ? { dynamicCommit } : {}),
    };
}

/** The new-chat marker's text. */
const NEW_CHAT_MARKER = "[Start a new chat]";

/** How many of the trim ledger's next entries the context report keeps. */
const TRIM_QUEUE_LENGTH = 8;

/** The context report's section of each `unformated` key of the no-template path (the history keys: none). */
const LEGACY_SECTIONS: Readonly<Record<string, ContextSectionKind | null>> = {
    main: "main",
    jailbreak: "jailbreak",
    chats: null,
    lorebook: "lorebook",
    globalNote: "globalNote",
    authorNote: "authornote",
    lastChat: null,
    description: "description",
    postEverything: "postEverything",
    personaPrompt: "persona",
};

/** A history-side prompt entry as assembly counted it when it pushed it (the marker is not counted). */
type ContextSource = {
    kind: "example" | "marker" | "greeting" | "message";
    tokens: number;
    /** A stored user message (a turn). */
    user: boolean;
    /** The stored message's id. */
    id?: string;
    /**
     * A greeting or message with nothing to send: blank text after its scripts and no media.
     * Formatting drops it and HypaV3 never summarizes it, so the report leaves it out of the history.
     */
    empty?: true;
};

/** `empty` for a history entry as built, by the rule formatting drops entries with. */
function emptySource(chat: OpenAIChat): { empty?: true } {
    return blankEntry(chat) ? { empty: true } : {};
}

/** The memory branch that ran, for the context report. */
type MemoryRun = {
    kind: NonNullable<ContextReport["memory"]>["kind"];
    coverage: "covered" | "gap" | "unknown";
    /** HypaV3's or Structured Memory's budget as the step applied it. */
    budget?: number;
    /** The token-mode amounts the step reduced to fit the context (empty when none was). */
    budgetReduced?: readonly HypaV3BudgetReduction[];
    /** HypaV3's meter data (`HypaV3StepResult`). */
    meter?: HypaV3Meter;
    /** Structured Memory's manifest, which the final prompt completes (`memoryManifestFields`). */
    manifest?: MemorySendManifest;
};

/** What a prompt entry carries: history-side sources, memory, or a part with no source (`untraced`). */
type EntryProvenance = { sources: ContextSource[]; memory: boolean; untraced: boolean };
type PromptSection = "static" | "history" | "memory" | "volatile";

/** The context report's section of a `plain`/`jailbreak`/`cot` card (`plain` cards by `type2`). */
function plainCardSection(card: PromptItemPlain): ContextSectionKind {
    if (card.type !== "plain") {
        return card.type;
    }
    return card.type2 === "main" ? "main" : card.type2 === "globalNote" ? "globalNote" : "plain";
}

/** Captured count-relevant fields; media strings are retained, never serialized or hashed. */
type EntrySignature = Pick<OpenAIChat, "role" | "content" | "name" | "multimodals">;

function entrySignature(chat: OpenAIChat): EntrySignature {
    return {
        role: chat.role,
        content: chat.content,
        name: chat.name,
        multimodals: chat.multimodals?.map(({ type, base64, width, height }) => ({ type, base64, width, height })),
    };
}

function sameEntrySignature(a: EntrySignature, b: EntrySignature): boolean {
    return (
        a.role === b.role &&
        a.content === b.content &&
        (a.name ?? null) === (b.name ?? null) &&
        (a.multimodals == null) === (b.multimodals == null) &&
        (a.multimodals?.length ?? 0) === (b.multimodals?.length ?? 0) &&
        (a.multimodals?.every((media, i) => {
            const other = b.multimodals![i];
            return (
                media.type === other.type &&
                media.width === other.width &&
                media.height === other.height &&
                media.base64.length === other.base64.length &&
                media.base64 === other.base64
            );
        }) ??
            true)
    );
}

/** Descriptor buckets avoid hashing media payloads; equal descriptors still compare captured strings. */
function signatureBuckets<T>() {
    type Bucket = { signature: EntrySignature; entries: T[]; next: number };
    const buckets = new Map<string, Bucket[]>();
    const keyOf = (signature: EntrySignature) =>
        JSON.stringify([
            signature.role,
            signature.content,
            signature.name ?? null,
            // An `editRequest` hook can return media without its payload, which then matches nothing.
            signature.multimodals?.map(({ type, base64, width, height }) => [type, base64?.length, width, height]) ??
                null,
        ]);
    return {
        add(signature: EntrySignature, entry: T) {
            const key = keyOf(signature);
            let matches = buckets.get(key);
            if (!matches) {
                matches = [];
                buckets.set(key, matches);
            }
            let bucket = matches.find((candidate) => sameEntrySignature(candidate.signature, signature));
            if (!bucket) {
                bucket = { signature, entries: [], next: 0 };
                matches.push(bucket);
            }
            bucket.entries.push(entry);
        },
        has(signature: EntrySignature): boolean {
            return !!buckets.get(keyOf(signature))?.some(({ signature: held }) => sameEntrySignature(held, signature));
        },
        take(signature: EntrySignature): T | undefined {
            const bucket = buckets
                .get(keyOf(signature))
                ?.find(
                    (candidate) =>
                        candidate.next < candidate.entries.length && sameEntrySignature(candidate.signature, signature),
                );
            return bucket ? bucket.entries[bucket.next++] : undefined;
        },
    };
}

const isMemoryEntry = (chat: OpenAIChat) => chat.memo === "supaMemory" || chat.memo === "hypaMemory";

/**
 * Gives copies returned by memory their stored-message source first, else the first unclaimed
 * entry with the same signature. Synthesized memory entries never adopt history sources.
 */
function adoptSources(
    chats: readonly OpenAIChat[],
    before: readonly { chat: OpenAIChat; signature: EntrySignature }[],
    sourceOf: Map<OpenAIChat, ContextSource>,
    messageSourceById: ReadonlyMap<string, ContextSource>,
) {
    let missing = false;
    for (const chat of chats) {
        if (isMemoryEntry(chat)) {
            sourceOf.delete(chat);
            continue;
        }
        const source = sourceOf.get(chat) ?? (chat.memo !== undefined ? messageSourceById.get(chat.memo) : undefined);
        if (source) {
            sourceOf.set(chat, source);
        } else {
            missing = true;
        }
    }
    if (!missing) return;
    const present = new Set(chats);
    const claimed = new Set(chats.map((chat) => sourceOf.get(chat)));
    const bySignature = signatureBuckets<ContextSource>();
    for (const { chat, signature } of before) {
        const source = sourceOf.get(chat);
        if (source && !present.has(chat) && !claimed.has(source)) {
            bySignature.add(signature, source);
        }
    }
    for (const chat of chats) {
        if (isMemoryEntry(chat) || sourceOf.has(chat)) {
            continue;
        }
        const source = bySignature.take(entrySignature(chat));
        if (source) {
            sourceOf.set(chat, source);
        }
    }
}

/**
 * Trace hook results from the pre-hook snapshot: identity first, then stored-message memo, then
 * an unclaimed removed entry's signature. Rewritten memory retains only uncertain provenance.
 */
function traceEditedEntries(
    formated: readonly OpenAIChat[],
    before: readonly {
        chat: OpenAIChat;
        signature: EntrySignature;
        provenance: EntryProvenance | null;
        section: PromptSection | undefined;
        prefixMemory: boolean;
        longTermMemory: boolean;
        midTermMemory: boolean;
        volatileMemory: boolean;
        preDynamic: boolean;
        bufferedCovered: boolean;
    }[],
    mergedProvenance: Map<OpenAIChat, EntryProvenance>,
    messageSourceById: ReadonlyMap<string, ContextSource>,
    entrySections: Map<OpenAIChat, PromptSection>,
    prefixMemoryEntries: Set<OpenAIChat>,
    longTermMemoryEntries: Set<OpenAIChat>,
    midTermMemoryEntries: Set<OpenAIChat>,
    volatileMemoryEntries: Set<OpenAIChat>,
    preDynamicEntries: Set<OpenAIChat>,
    bufferedCoveredEntries: Set<OpenAIChat>,
    bufferedCoveredSources: ReadonlySet<ContextSource>,
) {
    const present = new Set(formated);
    const known = new Map(before.map((entry) => [entry.chat, entry]));
    const claimed = new Set<ContextSource>();
    const traced = new Set<OpenAIChat>();
    for (const chat of formated) {
        if (!chat) {
            continue;
        }
        const original = known.get(chat);
        if (original?.section) entrySections.set(chat, original.section);
        if (original?.prefixMemory) prefixMemoryEntries.add(chat);
        if (original?.longTermMemory) longTermMemoryEntries.add(chat);
        if (original?.preDynamic) preDynamicEntries.add(chat);
        const signatureUnchanged = original ? sameEntrySignature(chat, original.signature) : false;
        if (original?.midTermMemory && signatureUnchanged) midTermMemoryEntries.add(chat);
        if (original?.volatileMemory && signatureUnchanged) volatileMemoryEntries.add(chat);
        const source = !isMemoryEntry(chat) && chat.memo !== undefined ? messageSourceById.get(chat.memo) : undefined;
        if (original?.bufferedCovered || (!original && source && bufferedCoveredSources.has(source))) {
            bufferedCoveredEntries.add(chat);
        }
        let provenance = original
            ? original.provenance
            : source
              ? { sources: [source], memory: false, untraced: false }
              : null;
        if (provenance?.memory && original && !signatureUnchanged) {
            provenance = { ...provenance, untraced: true };
        }
        if (original || source) {
            traced.add(chat);
            if (provenance) {
                mergedProvenance.set(chat, provenance);
                for (const source of provenance.sources) {
                    claimed.add(source);
                }
            }
        }
    }
    const bySignature = signatureBuckets<(typeof before)[number]>();
    const sectionBySignature = signatureBuckets<(typeof before)[number]>();
    for (const entry of before) {
        const { chat, signature, provenance } = entry;
        if (!present.has(chat) && !(provenance?.sources.length === 1 && claimed.has(provenance.sources[0]))) {
            (provenance ? bySignature : sectionBySignature).add(signature, entry);
        }
    }
    for (const chat of formated) {
        if (!chat || traced.has(chat)) {
            continue;
        }
        const signature = entrySignature(chat);
        const matched = bySignature.take(signature) ?? sectionBySignature.take(signature);
        if (matched?.section) entrySections.set(chat, matched.section);
        if (matched?.prefixMemory) prefixMemoryEntries.add(chat);
        if (matched?.longTermMemory) longTermMemoryEntries.add(chat);
        if (matched?.midTermMemory) midTermMemoryEntries.add(chat);
        if (matched?.volatileMemory) volatileMemoryEntries.add(chat);
        if (matched?.preDynamic) preDynamicEntries.add(chat);
        if (matched?.bufferedCovered) bufferedCoveredEntries.add(chat);
        const provenance =
            isMemoryEntry(chat) && !matched?.provenance?.memory
                ? { sources: [], memory: true, untraced: true }
                : matched?.provenance;
        if (provenance) {
            mergedProvenance.set(chat, provenance);
        }
    }
}

/**
 * The context report of an assembled prompt (`MessageGenerationInfo.context`): sections from the
 * counts assembly made, history kept by the sources in the final prompt, the trim ledger's next
 * entries, the memory step's kind and coverage, and the lore budget. Structured Memory's gap
 * includes non-blank history lost in the final token recheck.
 */
function buildContextReport(arg: {
    db: Database;
    input: AssembleInput;
    inputTokens: number;
    toolSchemaTokens: number;
    /** The count of the messages the request layer inserts (`AssemblyHost.insertedMessages`). */
    interceptionTokens: number;
    maxContextTokens: number;
    /** The final prompt. */
    formated: readonly OpenAIChat[];
    provenanceOf: (chat: OpenAIChat) => EntryProvenance | null;
    /** Each entry's count in the recheck, before any removal. */
    recheckTokens: ReadonlyMap<OpenAIChat, number>;
    /** Entries the final token recheck cleared. */
    recheckCleared: ReadonlySet<OpenAIChat>;
    /** Covered buffered entries the final token recheck cleared. */
    recheckClearedBuffered: ReadonlySet<OpenAIChat>;
    /** Context sources of covered buffered entries selected for this send. */
    bufferedCoveredSources: ReadonlySet<ContextSource>;
    attributionExact: boolean;
    sectionTokens: ReadonlyMap<ContextSectionKind, number>;
    historySources: readonly ContextSource[];
    /** The sources of the entries the memory step or the trim loop left. */
    assembledSources: ReadonlySet<ContextSource>;
    sourceOf: ReadonlyMap<OpenAIChat, ContextSource>;
    messageSourceById: ReadonlyMap<string, ContextSource>;
    marker: OpenAIChat | null;
    trimLedger: { headroom: number; next: readonly OpenAIChat[] } | null;
    memoryRun: MemoryRun | null;
    /** Each manifest item's entries that held its tag or fragment tags (`itemTagHolders`), by item index. */
    memoryTagHolders: readonly MemoryItemTagHolders[] | null;
    hadMemoryEntries: boolean;
    /** Each entry's prompt section; `traceEditedEntries` carries it to the entries `editRequest` returned. */
    entrySections: ReadonlyMap<OpenAIChat, PromptSection>;
    /** Traced mid-term memory entries placed at the start of the `dynamic` slot. */
    midTermMemoryEntries: ReadonlySet<OpenAIChat>;
    /** Traced dynamic/volatile memory entries placed at the end of the `dynamic` slot. */
    volatileMemoryEntries: ReadonlySet<OpenAIChat>;
    /** How many entries of `midTermMemoryEntries` and of `volatileMemoryEntries` assembly placed on this send. */
    memoryMidTermPlaced: number;
    memoryVolatilePlaced: number;
    /** The lorebook's part of a `volatile` memory entry that also holds lore, by its text. */
    dynamicLoreTokens: ReadonlyMap<string, number>;
    /** Count of `longTerm` prefix items whose tag and untouched prefix entry survived into the final prompt. */
    survivingPrefixCount: number;
    lore: LoreActivation;
    /** How the lore cache setting placed the card-bound entries; absent when it did not take effect. */
    loreCache?: NonNullable<ContextReport["lore"]["cache"]>;
    dynamicSection?: ContextReport["dynamicSection"];
    tokenScope: string;
    historyDigest: string;
}): ContextReport {
    let attributionExact = arg.attributionExact;
    const kept = new Set<ContextSource>();
    let memoryTokens = 0;
    let tracedMemorySurvives = false;
    let untracedMemory = false;
    // Structured Memory's dynamic-slot parts (mid-term + volatile): traced memory entries in the `volatile`
    // section. The lore cache's tail shares that section but carries no memory provenance.
    let memoryDynamicTokens = 0;
    let tracedMidTermCount = 0;
    let tracedVolatileCount = 0;
    let untracedDynamicMemory = false;
    for (const chat of arg.formated) {
        const provenance = arg.provenanceOf(chat);
        if (!provenance) {
            continue;
        }
        for (const source of provenance.sources) {
            kept.add(source);
        }
        if (provenance.memory) {
            if (provenance.untraced || provenance.sources.length > 0) {
                attributionExact = false;
                untracedMemory = true;
                if (arg.entrySections.get(chat) === "volatile" || !arg.entrySections.has(chat)) {
                    untracedDynamicMemory = true;
                }
            } else {
                tracedMemorySurvives = true;
                const volatile = arg.entrySections.get(chat) === "volatile";
                const loreTokens = volatile ? (arg.dynamicLoreTokens.get(chat.content) ?? 0) : 0;
                const tokens = (arg.recheckTokens.get(chat) ?? 0) - loreTokens;
                memoryTokens += tokens;
                if (volatile) {
                    memoryDynamicTokens += tokens;
                    if (arg.midTermMemoryEntries.has(chat)) {
                        tracedMidTermCount++;
                    }
                    if (arg.volatileMemoryEntries.has(chat)) {
                        tracedVolatileCount++;
                    }
                }
            }
        }
    }
    const memoryDynamicConfirmed =
        tracedMidTermCount === arg.memoryMidTermPlaced &&
        tracedVolatileCount === arg.memoryVolatilePlaced &&
        !untracedDynamicMemory;

    const history = { total: 0, kept: 0, totalUser: 0, keptUser: 0, droppedTokens: 0 };
    let historyTokens = 0;
    for (const source of arg.historySources) {
        if (source.empty) {
            continue;
        }
        history.total++;
        history.totalUser += source.user ? 1 : 0;
        if (kept.has(source)) {
            history.kept++;
            history.keptUser += source.user ? 1 : 0;
            historyTokens += source.tokens;
        } else {
            history.droppedTokens += source.tokens;
        }
    }
    let exampleTokens = 0;
    for (const source of kept) {
        if (source.kind === "example") {
            exampleTokens += source.tokens;
        }
    }

    const totals = new Map(arg.sectionTokens);
    const add = (kind: ContextSectionKind, tokens: number) => totals.set(kind, (totals.get(kind) ?? 0) + tokens);
    add("examples", exampleTokens);
    add("memory", memoryTokens);
    add("history", historyTokens);
    const sections = [...totals].filter(([, tokens]) => tokens !== 0).map(([kind, tokens]) => ({ kind, tokens }));
    const sectionSum = sections.reduce((sum, section) => sum + section.tokens, 0);

    const report: ContextReport = {
        v: 1,
        maxContext: arg.maxContextTokens,
        maxResponse: arg.db.maxResponse,
        input: arg.inputTokens,
        ...(arg.toolSchemaTokens > 0 ? { toolSchemas: arg.toolSchemaTokens } : {}),
        ...(arg.interceptionTokens > 0 ? { interceptions: arg.interceptionTokens } : {}),
        sections,
        adjustment: arg.inputTokens - sectionSum,
        attributionExact,
        history,
        lore: {
            budgetUsed: arg.lore.budget.used,
            budget: arg.lore.budget.limit,
            rejectedCount: arg.lore.budget.rejectedCount,
            rejectedTokens: arg.lore.budget.rejectedTokens,
            rejected: reportedLoreRejections(arg.lore.budget.rejected),
            active: arg.lore.actives.length,
            ...(arg.loreCache ? { cache: arg.loreCache } : {}),
        },
        ...(arg.dynamicSection ? { dynamicSection: arg.dynamicSection } : {}),
        tokenScope: arg.tokenScope,
        historyDigest: arg.historyDigest,
    };

    if (arg.trimLedger) {
        const trim = contextTrim(arg, arg.trimLedger, kept);
        if (trim) {
            report.trim = trim;
        }
    }
    if (arg.memoryRun) {
        const bufferedClearedSources = new Set<ContextSource>();
        for (const chat of arg.recheckClearedBuffered) {
            const provenance = arg.provenanceOf(chat);
            if (!provenance || provenance.memory) {
                continue;
            }
            for (const source of provenance.sources) {
                if (source.kind === "greeting" || source.kind === "message") {
                    bufferedClearedSources.add(source);
                }
            }
        }
        for (const chat of arg.recheckCleared) {
            const provenance = arg.provenanceOf(chat);
            if (!provenance || provenance.memory) {
                continue;
            }
            for (const source of provenance.sources) {
                if (arg.bufferedCoveredSources.has(source)) {
                    bufferedClearedSources.add(source);
                }
            }
        }
        // History the step kept raw and the prompt then lost is not covered by the summaries either,
        // except covered buffered entries that yielded cleanly during the final token recheck.
        const lostAfter = [...arg.assembledSources].some(
            (source) =>
                source.kind !== "example" &&
                source.kind !== "marker" &&
                !source.empty &&
                !kept.has(source) &&
                !bufferedClearedSources.has(source),
        );
        const manifest = arg.memoryRun.manifest;
        let lateGapTokens = 0;
        if (arg.memoryRun.kind === "structuredMemory" && manifest) {
            const lateGapSources = new Set<ContextSource>();
            for (const chat of arg.recheckCleared) {
                const provenance = arg.provenanceOf(chat);
                if (!provenance || provenance.memory) {
                    continue;
                }
                for (const source of provenance.sources) {
                    if (
                        (source.kind === "greeting" || source.kind === "message") &&
                        !source.empty &&
                        !kept.has(source) &&
                        !bufferedClearedSources.has(source)
                    ) {
                        lateGapSources.add(source);
                    }
                }
            }
            for (const source of lateGapSources) {
                lateGapTokens += source.tokens;
            }
        }
        const verified = manifest
            ? verifiedItems(manifest.items, arg.memoryTagHolders, arg.formated)
            : { items: [], anyFragmentSurvived: false };
        const items = verified.items;
        // Two card parts can be lost apart, so another traced memory entry proves nothing about an item.
        const lostMemory =
            ((arg.memoryRun.kind === "hypaV3" || arg.memoryRun.kind === "structuredMemory") &&
                ((arg.hadMemoryEntries && !tracedMemorySurvives) || untracedMemory)) ||
            items.some(({ verified }) => !verified);
        const lateUnseen =
            arg.memoryRun.kind === "structuredMemory" &&
            manifest !== undefined &&
            items.length === 0 &&
            [...bufferedClearedSources].some((source) => !source.empty && !kept.has(source));
        const budgetReduced = arg.memoryRun.budgetReduced ?? [];
        const placementReport =
            arg.memoryRun.kind === "structuredMemory"
                ? resolveContextMemoryPlacement({
                      manifest,
                      survivingPrefixCount: arg.survivingPrefixCount,
                      memoryTagHolders: arg.memoryTagHolders,
                      keptFinal: new Set(arg.formated),
                      provenanceOf: arg.provenanceOf,
                      memoryMidTermPlaced: arg.memoryMidTermPlaced,
                      tracedMidTermCount,
                      untracedDynamicMemory,
                      untracedMemory,
                  })
                : undefined;
        report.memory = {
            kind: arg.memoryRun.kind,
            tokens: memoryTokens,
            // Dynamic memory sums mid-term and dynamic parts once each; omit when any placed part was removed or altered.
            ...(arg.memoryRun.kind === "structuredMemory" && memoryDynamicConfirmed
                ? { dynamic: memoryDynamicTokens }
                : {}),
            ...(arg.memoryRun.budget !== undefined ? { budget: arg.memoryRun.budget } : {}),
            ...(budgetReduced.length > 0
                ? {
                      budgetReduced: budgetReduced.map(({ field, configured, applied }) => ({
                          field,
                          configured,
                          applied,
                      })),
                  }
                : {}),
            coverage:
                (lateGapTokens > 0 || lateUnseen) && !lostMemory
                    ? "gap"
                    : lostMemory || (arg.memoryRun.coverage === "covered" && lostAfter)
                      ? "unknown"
                      : arg.memoryRun.coverage,
            ...(manifest ? memoryManifestFields(manifest, items, lateGapTokens, verified.anyFragmentSurvived) : {}),
            ...(placementReport ? { placement: placementReport } : {}),
        };
        const meter = arg.memoryRun.meter;
        if (meter) {
            // A summary lost from the prompt covers nothing it left out.
            if (!lostMemory) {
                // The greeting's memo is `undefined`; a legacy message without an id matches nothing.
                report.memory.summarized = arg.historySources.filter(
                    (source) =>
                        !kept.has(source) &&
                        !source.empty &&
                        (source.kind === "greeting" || source.id !== undefined) &&
                        meter.summarizedMemos.has(source.id),
                ).length;
            }
            const prepared = arg.historySources.filter(
                (source) =>
                    kept.has(source) &&
                    (source.kind === "greeting" || source.id !== undefined) &&
                    meter.preparedMemos.has(source.id),
            ).length;
            if (prepared > 0) {
                report.memory.prepared = prepared;
            }
            report.memory.reserved = meter.forecast.reserved;
            report.memory.summarizeIn = meter.forecast.summarizeIn;
            if (meter.lookahead && meter.forecast.lookaheadIn !== null) {
                report.memory.lookaheadIn = meter.forecast.lookaheadIn;
            }
        }
    }
    return report;
}

type MemoryItemTagHolders =
    | { kind: "whole"; tag: string; entries: OpenAIChat[] }
    | {
          kind: "fragments";
          fragments: { key: string; tag: string; slots: readonly CharacterSectionSlot[]; entries: OpenAIChat[] }[];
      };

function fragmentTagKey(tag: string): string {
    const hash = tag.lastIndexOf("#");
    return hash >= 0 && tag.endsWith("]") ? tag.slice(hash + 1, -1) : "";
}

function resolveContextMemoryPlacement(arg: {
    manifest: MemorySendManifest | undefined;
    survivingPrefixCount: number;
    memoryTagHolders: readonly MemoryItemTagHolders[] | null;
    keptFinal: ReadonlySet<OpenAIChat>;
    provenanceOf: (chat: OpenAIChat) => EntryProvenance | null;
    memoryMidTermPlaced: number;
    tracedMidTermCount: number;
    untracedDynamicMemory: boolean;
    untracedMemory: boolean;
}): ContextMemoryPlacement | undefined {
    const plan = arg.manifest?.placementPlan;
    if (!plan) return undefined;
    if (!plan.useDynamicSlot) {
        return { action: "unsplit" };
    }
    const midTermIncluded = arg.untracedDynamicMemory
        ? undefined
        : arg.memoryMidTermPlaced > 0 && arg.tracedMidTermCount === arg.memoryMidTermPlaced;
    const withMidTerm = (base: Omit<ContextMemoryPlacement, "midTermIncluded">): ContextMemoryPlacement => ({
        ...base,
        ...(midTermIncluded !== undefined ? { midTermIncluded } : {}),
    });

    if (!plan.tracked) {
        if (plan.plannedPrefixCount === 0 && !arg.untracedMemory) {
            return withMidTerm({ action: "none" });
        }
        return withMidTerm({ action: "unknown" });
    }
    if (arg.survivingPrefixCount < plan.plannedPrefixCount) {
        return withMidTerm({ action: "unknown" });
    }
    if (!plan.hadPreviousLongTerm && plan.plannedPrefixCount === 0) {
        return withMidTerm({ action: "none" });
    }
    if (!plan.hadPreviousLongTerm && plan.plannedPrefixCount > 0) {
        return withMidTerm({ action: "initial" });
    }
    if (!plan.longTermRebuilt) {
        let stagedSurvived = false;
        if (plan.stagedLongTermTags.length > 0 && arg.memoryTagHolders) {
            const stagedSet = new Set(plan.stagedLongTermTags);
            const entrySurvivedTraced = (chat: OpenAIChat) =>
                arg.keptFinal.has(chat) && !arg.provenanceOf(chat)?.untraced;
            for (const holder of arg.memoryTagHolders) {
                if (holder.kind === "whole") {
                    if (stagedSet.has(holder.tag) && holder.entries.some(entrySurvivedTraced)) {
                        stagedSurvived = true;
                        break;
                    }
                } else if (
                    holder.fragments.some((frag) => stagedSet.has(frag.tag) && frag.entries.some(entrySurvivedTraced))
                ) {
                    stagedSurvived = true;
                    break;
                }
            }
        }
        return withMidTerm({
            action: "reused",
            ...(stagedSurvived ? { staged: true } : {}),
        });
    }
    const rawReason = plan.rebuildReason;
    const reason: ContextMemoryPlacementReason =
        rawReason && (CONTEXT_MEMORY_PLACEMENT_REASONS as readonly string[]).includes(rawReason)
            ? (rawReason as ContextMemoryPlacementReason)
            : "longTerm_changed";
    return withMidTerm({ action: "rebuilt", reason });
}

/** Every tag of a manifest's items: one per item, or one per fragment of a split item. */
const manifestTags = ({ items, itemFragments }: Pick<MemorySendManifest, "items" | "itemFragments">): string[] =>
    items.flatMap((item, index) => {
        const fragments = itemFragments?.[index];
        return fragments?.length ? fragments.map(({ tag }) => tag) : [itemTag(item)];
    });

/**
 * The entries that hold each of the manifest's tags, by tag, with every tag taken out of their text. Tags
 * are read after `editRequest` because they are the only mark its rebuilt entries keep; the model never
 * needs them, so the request goes without.
 */
function takeItemTags(
    manifest: Pick<MemorySendManifest, "items" | "itemFragments">,
    formated: readonly OpenAIChat[],
): Map<string, OpenAIChat[]> {
    const entriesByTag = new Map<string, OpenAIChat[]>(manifestTags(manifest).map((tag) => [tag, []]));
    for (const chat of new Set(formated)) {
        if (!chat.content.includes("[m:")) continue;
        for (const [tag, entries] of entriesByTag) {
            if (chat.content.includes(tag)) {
                entries.push(chat);
                chat.content = chat.content.replaceAll(`${tag} `, "").replaceAll(tag, "");
            }
        }
    }
    return entriesByTag;
}

/** Each item's entries that held its tag (or per-fragment tags for split items), by item index. */
function itemTagHolders(
    { items, itemFragments }: Pick<MemorySendManifest, "items" | "itemFragments">,
    entriesByTag: ReadonlyMap<string, readonly OpenAIChat[]>,
): MemoryItemTagHolders[] {
    const entriesOf = (tag: string) => [...(entriesByTag.get(tag) ?? [])];
    return items.map((item, index) => {
        const fragments = itemFragments?.[index];
        if (!fragments?.length) {
            const tag = itemTag(item);
            return { kind: "whole", tag, entries: entriesOf(tag) };
        }
        return {
            kind: "fragments",
            fragments: fragments.map(({ tag, slots }) => ({
                key: fragmentTagKey(tag),
                tag,
                slots,
                entries: entriesOf(tag),
            })),
        };
    });
}

/** The indexes of the final entries that held an item's tag or any of its fragment tags, and of `others`. */
function heldEntryIndexes(
    holders: readonly MemoryItemTagHolders[],
    formated: readonly OpenAIChat[],
    others: readonly OpenAIChat[],
): number[] {
    const held = new Set<OpenAIChat>(others);
    for (const holder of holders) {
        if (holder.kind === "whole") {
            for (const chat of holder.entries) held.add(chat);
        } else {
            for (const fragment of holder.fragments) {
                for (const chat of fragment.entries) held.add(chat);
            }
        }
    }
    return formated.flatMap((chat, index) => (held.has(chat) ? [index] : []));
}

/**
 * `items` with `verified` set: an entry that held the item's tag (or every fragment's tag for a split
 * item) is still in the final prompt. When only a subset of a split item's fragments survived, `verified`
 * is `false` and `slots.included` is narrowed to the surviving fragments' slots.
 */
function verifiedItems(
    items: readonly MemoryManifestItem[],
    holders: readonly MemoryItemTagHolders[] | null,
    formated: readonly OpenAIChat[],
): { items: MemoryManifestItem[]; anyFragmentSurvived: boolean } {
    const kept = new Set(formated);
    let anyFragmentSurvived = false;
    const verified = items.map((item, index): MemoryManifestItem => {
        const holder = holders?.[index];
        if (!holder) {
            return { ...item, verified: false };
        }
        if (holder.kind === "whole") {
            return {
                ...item,
                verified: holder.entries.some((chat) => kept.has(chat)),
            };
        }
        const surviving = holder.fragments.filter((fragment) => fragment.entries.some((chat) => kept.has(chat)));
        if (surviving.length > 0) {
            anyFragmentSurvived = true;
        }
        if (surviving.length === holder.fragments.length) {
            return { ...item, verified: true };
        }
        if (!item.slots) {
            return { ...item, verified: false };
        }
        const survivingSlots = new Set(surviving.flatMap((fragment) => fragment.slots));
        return {
            ...item,
            verified: false,
            slots: {
                ...item.slots,
                included: item.slots.included.filter((slot) => survivingSlots.has(slot)),
            },
        };
    });
    return { items: verified, anyFragmentSurvived };
}

/** The report's fields of a Structured Memory send, the card's stage read from `items`, verified. */
function memoryManifestFields(
    manifest: MemorySendManifest,
    items: readonly MemoryManifestItem[],
    lateGapTokens: number,
    anyFragmentSurvived = false,
): Partial<NonNullable<ContextReport["memory"]>> {
    const { excluded, excludedTotal, quietThreads, quietTotal, lanes, gapTokens, writer, stages, writerStage } =
        manifest;
    const found = items.filter(({ verified }) => verified).length;
    const card =
        items.length === 0
            ? "empty"
            : found === items.length
              ? "verified"
              : found > 0 || anyFragmentSurvived
                ? "partial"
                : "notVerified";
    return {
        items,
        excluded,
        excludedTotal,
        ...(quietThreads !== undefined ? { quietThreads } : {}),
        ...(quietTotal !== undefined ? { quietTotal } : {}),
        lanes,
        ...(manifest.eventsStatus !== undefined ? { eventsStatus: manifest.eventsStatus } : {}),
        gapTokens: gapTokens + lateGapTokens,
        ...(manifest.confirmedThrough !== undefined ? { confirmedThrough: manifest.confirmedThrough } : {}),
        writer,
        stages: [
            ...stages,
            ...(lateGapTokens > 0 && !stages.some(({ stage }) => stage === "gap")
                ? [{ stage: "gap" as const, reason: "unasked" }]
                : []),
            { stage: "card", reason: card },
            ...(writerStage !== undefined ? [{ stage: "writer" as const, reason: writerStage }] : []),
        ],
    };
}

/**
 * The trim ledger of the report: the next entries' counts as the loop subtracts them. The marker's
 * count is its recheck count while it reached the prompt unchanged; without one there is no ledger.
 * Blank history folds into the preceding queue entry, or headroom before the first one, since it
 * frees tokens without displacing a message. A non-blank queued message absent from the prompt, or
 * a blank continue target (whose count the meter expects in the last slot), makes the ledger unusable.
 */
function contextTrim(
    arg: Parameters<typeof buildContextReport>[0],
    ledger: { headroom: number; next: readonly OpenAIChat[] },
    kept: ReadonlySet<ContextSource>,
): ContextReport["trim"] | null {
    const continued =
        arg.input.continueMessageId !== undefined ? arg.messageSourceById.get(arg.input.continueMessageId) : undefined;
    if (continued?.empty) {
        return null;
    }
    let headroom = ledger.headroom - arg.toolSchemaTokens - arg.interceptionTokens;
    const queue: ContextTrimEntry[] = [];
    for (const chat of ledger.next) {
        const source = arg.sourceOf.get(chat);
        if (!source) {
            return null;
        }
        if (source.empty) {
            const previous = queue.at(-1);
            if (previous) {
                previous.tokens += source.tokens;
            } else {
                headroom += source.tokens;
            }
            continue;
        }
        if ((source.kind === "greeting" || source.kind === "message") && !kept.has(source)) {
            return null;
        }
        if (source.kind === "marker") {
            const tokens = markerRecheckTokens(arg, source);
            if (tokens === undefined) {
                return null;
            }
            queue.push({ tokens, kind: "marker", user: false });
        } else {
            queue.push({
                tokens: source.tokens,
                kind: source.kind === "example" ? "example" : "message",
                user: source.user,
            });
        }
    }
    if (headroom < 0) {
        return null;
    }
    return {
        headroom,
        queue,
        ...(continued && arg.assembledSources.has(continued)
            ? { replyPrefix: { messageId: arg.input.continueMessageId!, tokens: continued.tokens } }
            : {}),
        perMessage: arg.input.chatAdditonalTokens,
    };
}

/** The recheck's count of the new-chat marker as it was pushed (not merged or rewritten), if it reached the prompt. */
function markerRecheckTokens(arg: Parameters<typeof buildContextReport>[0], source: ContextSource): number | undefined {
    const signature = entrySignature({ role: "system", content: NEW_CHAT_MARKER });
    for (const [chat, tokens] of arg.recheckTokens) {
        const provenance = arg.provenanceOf(chat);
        if (
            (chat === arg.marker || (provenance?.sources.length === 1 && provenance.sources[0] === source)) &&
            sameEntrySignature(chat, signature)
        ) {
            return tokens;
        }
    }
    return undefined;
}

/** What identifies a removable prompt entry across `editRequest`: its role, text, and media. */
function removableIdentity(signature: EntrySignature): EntrySignature {
    return { ...signature, name: undefined };
}

/** The removable entries of `entries` by identity; none for an identity an unremovable entry shares. */
function removableEntries(entries: readonly { chat: OpenAIChat; signature: EntrySignature }[]) {
    const kept = signatureBuckets<OpenAIChat>();
    const removable = signatureBuckets<OpenAIChat>();
    for (const { chat, signature } of entries) {
        if (!chat.removable) {
            kept.add(removableIdentity(signature), chat);
        }
    }
    for (const { chat, signature } of entries) {
        const identity = removableIdentity(signature);
        if (chat.removable && !kept.has(identity)) {
            removable.add(identity, chat);
        }
    }
    return removable;
}

/**
 * The source of each entry of the history HypaV3 gets (D15): the example dialogue and the new-chat
 * marker by memo, the greeting by its `fmIndex` and stored text, each message by its id and stored
 * text, from the snapshots the entries were built from. Null when the entries do not line up with
 * them.
 */
function hypaV3Sources(
    chats: readonly OpenAIChat[],
    historyStart: number,
    greeting: { fmIndex: Chat["fmIndex"]; text: string } | null,
    ms: readonly Message[],
): (() => HypaV3EntrySource[]) | null {
    const start = historyStart + (greeting ? 1 : 0);
    if (start + ms.length !== chats.length || (greeting && chats[historyStart].memo !== undefined)) return null;
    if (ms.some((message, index) => message.chatId !== chats[start + index].memo)) return null;
    const prefix = chats.slice(0, historyStart).map((chat) => chat.memo);
    // Keep primitive values from this read even if a source changes while the reply is generated.
    const messages = ms.map(({ chatId, data }) => ({ chatId, data }));
    let sources: HypaV3EntrySource[] | undefined;
    return () => {
        if (sources) return sources;
        sources = prefix.map((memo) => ({ kind: "other", memo }));
        if (greeting) {
            sources.push({ kind: "greeting", fmIndex: greeting.fmIndex, textHash: hypaV3SourceHash(greeting.text) });
        }
        for (const message of messages) {
            sources.push({ kind: "message", id: message.chatId, textHash: hypaV3SourceHash(message.data) });
        }
        return sources;
    };
}
