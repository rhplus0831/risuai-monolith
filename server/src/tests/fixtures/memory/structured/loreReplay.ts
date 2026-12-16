// Lorebook prompt-cache replay (not a test file itself). It advances the cache replay's story through
// the real lore pipeline (shared activation, real CBS, the lore snapshot store and its commit) and
// assembles every turn once per lane. A lane is one `promptSettings.loreCacheMode` with its own
// Structured Memory placement store, lore snapshot store, chat variables and provider cache pools, so
// the modes are compared over exactly the same turns and the same Structured Memory records.

import { createHash } from "node:crypto";
import { createCbsEvaluator } from "../../../../../../shared/cbs/evaluator.ts";
import { CONTEXT_LORE_CACHE_REASONS, type ContextLoreCacheReason } from "../../../../../../shared/contextReport.ts";
import type { Chat, Database, character, loreBook } from "../../../../../../shared/database.ts";
import { pickHashRand, sfc32 } from "../../../../../../shared/hashRand.ts";
import { activateLore, type LoreActivation } from "../../../../../../shared/lore/activation.ts";
import { prebuiltPresets } from "../../../../../../shared/presetTemplates.ts";
import type { PromptItem, PromptSettings } from "../../../../../../shared/prompt.ts";
import { replaceScopeChat, scopeChat, scopeWithPreset } from "../../../../jobs/jobScope.ts";
import { getGenerationModelString } from "../../../../prompt/assemble.ts";
import {
    createLoreSnapshotStore,
    DEFAULT_LORE_CACHE_TTL_MS,
    loreEntryIdentities,
    type LoreSnapshot,
    type LoreSnapshotScope,
    type LoreSnapshotStore,
} from "../../../../prompt/lorePlacement.ts";
import {
    createPlacementStore,
    type CoalescedMaintenanceReport,
    type StructuredMemoryPlacementStore,
} from "../../../../prompt/memory/structured/placementState.ts";
import { createTokenizers, type TokenizerFamily, type Tokenizers } from "../../../../prompt/tokenizers/index.ts";
import { createNodeCbsHost } from "../../../cbsHost.ts";
import {
    type CacheProvider,
    classifyPromptEntries,
    createPromptCachePool,
    memoizePromptTokenizer,
    type PromptBlockCategory,
    type PromptCachePool,
    type PromptComparisonResult,
    type PromptSnapshot,
} from "./cacheDiagnostics.ts";
import {
    assembleReplayTurn,
    average,
    createReplayWorld,
    makeProviderTokenizer,
    PROVIDERS,
    type ProviderReplaySummary,
    rangeStats,
    safeMedian,
    summarizeProviderComparisons,
    type TokenRangeStats,
} from "./cacheReplay.ts";
import { CHARACTER_ID, CHAT_ID, REPO_ROOT } from "./harness.ts";
import { generateStory, type Story, type StoryLanguage } from "./story.ts";

export type LoreReplayMode = "off" | "split" | "snapshot";

/** One `promptSettings.loreCacheMode` replayed beside the others. */
export interface LoreReplayLane {
    name: string;
    mode: LoreReplayMode;
    /**
     * `snapshot` only: rebuild the card for cost alone on every K-th send since the lane's last rebuild
     * of any kind, that is once the card was reused on the K-1 sends before. Such a send hands the lore
     * placement an assumed lifetime of 1 ms, so assembly takes its own `expired` rebuild while the
     * simulated provider cache is still warm. It needs time to pass between turns.
     */
    forcedRebuildEvery?: number;
}

/** A lorebook edit written to the stored character before the send of `turn`. */
export interface LoreReplayEdit {
    turn: number;
    /** The entry's index in the replay's lorebook. */
    entry: number;
    patch: Partial<loreBook>;
}

export interface LoreReplayOptions {
    language?: StoryLanguage;
    turns?: number;
    seed?: number;
    maxContext?: number;
    maxResponse?: number;
    memoryMaxTokens?: number;
    windowTurns?: number;
    useDynamicSlot?: boolean;
    automaticCachePoint?: boolean;
    models?: { anthropic?: string; openai?: string };
    dir?: string;
    tokenizers?: Tokenizers;
    tokenizerFamily?: TokenizerFamily;
    /** Default: `off`, `split` and `snapshot`. */
    lanes?: LoreReplayLane[];
    /** The character's lorebook (default `generateStoryLorebook` of the story). */
    lorebook?: loreBook[];
    /** `providers.loreBookToken` (default 8000, the product's). */
    loreBudgetTokens?: number;
    /** `memoryTranslateMedia.loreBookDepth` (default 5, the product's). */
    loreScanDepth?: number;
    /** The character's own lore settings, which win over the two above. */
    loreSettings?: character["loreSettings"];
    /** The prompt preset's template (default the built-in "Default Prompt" one, `prebuiltPresets.OAI2`). */
    promptTemplate?: PromptItem[];
    /** False: the character's memory toggle is off, so no memory step runs and no writer task is handed off. */
    structuredMemory?: boolean;
    /** Simulated time between two turns (default 30 s). */
    turnIntervalMs?: number;
    /** Sessions: after every `turns` turns the next one comes `pauseMs` later instead of the interval. */
    session?: { turns: number; pauseMs: number };
    /** How long the simulated providers keep an unused cache entry (default 5 minutes; 0: forever). */
    providerCacheLifetimeMs?: number;
    /**
     * The lifetime the app assumes, for the Structured Memory placement and the lore snapshot alike, as
     * the runner passes one value to both (default 5 minutes; 0: time never counts as expiry).
     */
    assumedCacheLifetimeMs?: number;
    /** Anthropic's lookback window in content blocks (default 20, the provider's). */
    anthropicLookbackBlocks?: number;
    loreEdits?: LoreReplayEdit[];
    /**
     * The character's description (default empty; `generateStoryDescription` makes one of a given size).
     * The default template sends it in front of the lorebook card, so it is text a rebuilt card moves on
     * Anthropic and text OpenAI still reads once it passes the smallest cacheable prefix.
     */
    characterDescription?: string;
}

/** One provider's side of a lane's turn: the request against the live cache entry it reads the most from. */
export interface LoreReplayProviderTurn {
    /** No earlier request of the lane was still cached. */
    cold: boolean;
    liveEntries: number;
    /** The turn whose request this one is compared with; null when cold. */
    baselineTurn: number | null;
    baselineAgeMs: number | null;
    totalInputTokens: number;
    matchedPrefixTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    uncachedInputTokens: number;
    cacheHit: boolean;
    firstBreakCategory: PromptBlockCategory | "none";
    /** Estimated input cost; null when the model's pricing is unknown. */
    totalUsd: number | null;
}

export interface LoreReplayLaneTurn {
    turn: number;
    /** The send's simulated time (ms). */
    at: number;
    promptEntryCount: number;
    /** `context.lore` of the send's report, without entry names. */
    lore: {
        budgetUsed: number;
        budget: number;
        rejectedCount: number;
        rejectedTokens: number;
        active: number;
        cache: {
            mode: "split" | "snapshot";
            card: number;
            retained: number;
            tail: number;
            reason: ContextLoreCacheReason | null;
        } | null;
    };
    /**
     * `snapshot` only: whether the active entries and the previous card's entries that are off exceed
     * the lore budget, as `loreSnapshotReasons` decides `overBudget`. The report names one reason and
     * this one last, so its `reason` alone undercounts it.
     */
    overBudget: boolean;
    /** The lane asked for a rebuild for cost alone on this send. */
    forcedRebuildAsked: boolean;
    /**
     * The send rebuilt the card only because the lane asked: it reports `expired`, the assumed lifetime
     * had not passed, Structured Memory did not rebuild its long-term prefix, and `overBudget` did not
     * apply. An entry or prefix change on the same send is not told apart, since the report names one
     * reason.
     */
    forcedRebuild: boolean;
    /** Identities of the active keyword entries the `lorebook` card would hold with the setting off. */
    activeKeywordEntries: string[];
    /** Eligible stored messages, and those of them in the prompt. */
    history: { total: number; kept: number };
    /** A hash of the prompt's leading static entries: everything in front of memory and history. */
    leadingStatic: string;
    /** A hash of the Structured Memory records the send read; null when it read none. */
    memoryRecords: string | null;
    prefixRebuilt: boolean;
    compactionCount: number;
    rawBufferTrimmed: boolean;
    rawBufferTokens: number;
    coalescedReason: CoalescedMaintenanceReport["reason"] | null;
    estimatedTtlExpired: boolean;
    providers: Record<CacheProvider, LoreReplayProviderTurn>;
}

/** A provider's summary for a lane. Its comparable turns are the ones that were not cold. */
export interface LoreReplayProviderSummary extends ProviderReplaySummary {
    coldTurns: number;
    /** `snapshot` only: the cache read on the turns that rebuilt the card and on those that reused it. */
    readOnRebuild: { turns: number; avgReadTokens: number } | null;
    readOnReuse: { turns: number; avgReadTokens: number } | null;
}

export interface LoreReplayLaneSummary {
    turnsReplayed: number;
    providers: Record<CacheProvider, LoreReplayProviderSummary>;
    /** `snapshot` only: the sends that rebuilt the card, by the reason their report names. */
    rebuilds: Record<ContextLoreCacheReason, number> | null;
    /** `snapshot` only: the sends that reused the card. */
    reuses: number | null;
    /** Sends on which the lane asked for a rebuild for cost alone, and those that rebuilt only for that. */
    forcedRebuildsAsked: number;
    forcedRebuilds: number;
    /** `snapshot` only: the sends on which `overBudget` applied, whatever reason the report names. */
    overBudgetTurns: number | null;
    /** Sends on which the budget pass left an entry out. */
    budgetRejectionTurns: number;
    /** Over the sends with a cache report; null for `off`. */
    cardTokens: TokenRangeStats | null;
    retainedTokens: TokenRangeStats | null;
    tailTokens: TokenRangeStats | null;
    /** Sends whose prompt did not hold every eligible stored message. */
    partialHistoryTurns: number;
    /** Sends after the first whose leading static entries differ from the send before. */
    leadingStaticChanges: number;
    prefixRebuilds: number;
}

/** How the active keyword entries of the card came and went over the replay (the first lane's). */
export interface LoreChurn {
    avgActive: number;
    medianActive: number;
    maxActive: number;
    /** Entries turning on, and off, per turn after the first. */
    avgTurnedOn: number;
    avgTurnedOff: number;
    /** Turns after the first on which at least one entry turned on or off. */
    turnsWithChange: number;
    /** The median number of consecutive turns an entry stayed active. */
    medianRunLength: number;
    /** Whether every lane had the same active keyword entries on every turn. */
    lanesAgree: boolean;
}

export interface LoreReplayResult {
    conditions: {
        language: StoryLanguage;
        turns: number;
        seed: number;
        maxContext: number;
        maxResponse: number;
        memoryMaxTokens: number | null;
        structuredMemory: boolean;
        windowTurns: number;
        useDynamicSlot: boolean;
        automaticCachePoint: boolean;
        models: Record<CacheProvider, string>;
        tokenizerFamily: TokenizerFamily;
        turnIntervalMs: number;
        session: { turns: number; pauseMs: number } | null;
        providerCacheLifetimeMs: number;
        assumedCacheLifetimeMs: number;
        anthropicLookbackBlocks: number;
        loreBudgetTokens: number;
        loreScanDepth: number;
        lorebook: { entries: number; alwaysActive: number; generated: boolean };
        loreEdits: { turn: number; entry: number; fields: string[] }[];
        /** The character description's size under `tokenizerFamily`; 0 for none. */
        characterDescriptionTokens: number;
    };
    churn: LoreChurn;
    /** Whether every lane read the same Structured Memory records on every turn. */
    memoryRecordsIdentical: boolean;
    lanes: { lane: LoreReplayLane; summary: LoreReplayLaneSummary; turns: LoreReplayLaneTurn[] }[];
}

export const DEFAULT_LORE_REPLAY_LANES: readonly LoreReplayLane[] = [
    { name: "off", mode: "off" },
    { name: "split", mode: "split" },
    { name: "snapshot", mode: "snapshot" },
];

// ---------------------------------------------------------------------------------------------
// The generated lorebook

type LoreWords = {
    /** Always-active entries: a name and a text, which may use `{{user}}` and `{{char}}`. */
    constants: { comment: string; content: string }[];
    /** The keyword entry that stays active: its key is in a detail line of every reply. */
    steady: { key: string; comment: string; content: string };
    /** Sentences about `{N}`, the entry's own name. */
    sentences: string[];
    /** How many of them an entry holds, least and most. */
    sentenceCount: [number, number];
};

const LORE_WORDS: Record<StoryLanguage, LoreWords> = {
    en: {
        constants: [
            {
                comment: "World",
                content:
                    "Setting: a narrow coastal country of fishing towns, salt roads and terraced hills. News travels by cart and by boat, so it is always a few days old. {{char}} tells the story from outside it and never takes part. {{user}} is a traveler passing through, known to few and trusted slowly. Seasons matter: storms close the roads in autumn, and spring brings traders up from the south. Coins are scarce inland, so favors and promises are a currency of their own.",
            },
            {
                comment: "Ground rules",
                content:
                    "Ground rules: nothing supernatural happens on stage; odd events have plain causes that may stay unexplained. People remember slights and kindnesses for years. A promise made before a witness is binding, and breaking one costs standing. Objects change hands by gift, loan or theft, and who holds what should stay consistent. Distances are real: a day's walk is a day's walk. Nobody knows what they were not present to see or were not told.",
            },
            {
                comment: "Voice",
                content:
                    "Voice: {{char}} writes in past tense, in short concrete paragraphs, and keeps to what can be seen and heard. Weather, light and small sounds carry the mood. Dialogue is sparse and indirect. {{char}} never decides what {{user}} says, feels or does, and ends each passage on something {{user}} can respond to. Names of people and places are used plainly, without titles.",
            },
        ],
        steady: {
            key: "lamp wick",
            comment: "Counting the hours",
            content:
                "Hours here are counted by the trimming of a lamp wick: one trimming is close to an hour. People say three trimmings ago the way others would name a clock time. A wick trimmed too often is taken as the sign of a nervous household, and a wick left long as the sign of a careless one.",
        },
        sentences: [
            "Talk of {N} tends to start small and grow with each telling.",
            "Older folk recall a time when {N} meant something else entirely.",
            "No two accounts of {N} agree on every detail.",
            "Children are taught a short rhyme about {N} before they can read.",
            "Strangers who ask about {N} usually get a shrug and a change of subject.",
            "There is a saying that {N} never looks the same twice.",
            "Records about {N} were kept once, but damp and time ruined them.",
            "Whatever else is true, {N} has outlasted three bad winters.",
            "Some swear that {N} brings luck when the weather turns.",
            "A few people would rather not speak of {N} after sunset.",
            "Songs mention {N} after the second verse and never before.",
            "It took years before anyone thought {N} worth a second look.",
            "Rumor has it that {N} changed the course of a feud long ago.",
            "Even the skeptics admit {N} has a way of turning up when needed.",
            "Travel journals give {N} a careful, slightly nervous paragraph.",
            "Nobody can say who first gave {N} that reputation.",
            "The young take {N} for granted; their elders do not.",
            "In lean seasons, people lean on stories about {N}.",
            "A faded painting in a back room shows {N} under a grey sky.",
            "Those who know {N} best tend to say the least.",
        ],
        sentenceCount: [5, 18],
    },
    ko: {
        constants: [
            {
                comment: "세계",
                content:
                    "배경: 어촌과 소금길, 계단식 언덕이 이어지는 좁은 해안 지방이다. 소식은 수레와 배로 전해지므로 늘 며칠씩 늦다. {{char}}는 이야기 바깥에서 전할 뿐 끼어들지 않는다. {{user}}는 지나가는 길손으로, 아는 사람이 적고 믿음을 얻는 데 시간이 걸린다. 가을에는 폭풍으로 길이 막히고 봄이면 남쪽 상인들이 찾아온다. 내륙에는 동전이 귀해서 호의와 약속이 곧 값을 한다.",
            },
            {
                comment: "규칙",
                content:
                    "규칙: 초자연적인 일은 눈앞에서 벌어지지 않는다. 이상한 일에도 평범한 까닭이 있으며 끝내 밝혀지지 않을 수도 있다. 사람들은 받은 모욕과 친절을 여러 해 기억한다. 증인 앞에서 한 약속은 반드시 지켜야 하고, 어기면 평판을 잃는다. 물건은 선물이나 빌림이나 도둑질로 주인이 바뀌며, 누가 무엇을 지녔는지는 앞뒤가 맞아야 한다. 거리는 실제와 같아서 하루 길은 하루가 걸린다. 누구도 직접 보지 못했거나 듣지 못한 일은 알지 못한다.",
            },
            {
                comment: "문체",
                content:
                    "문체: {{char}}는 과거형으로, 짧고 구체적인 문단으로 쓰며 보고 들을 수 있는 것만 적는다. 날씨와 빛과 작은 소리로 분위기를 전한다. 대화는 드물고 에둘러 한다. {{char}}는 {{user}}의 말과 감정과 행동을 정하지 않으며, 매번 {{user}}가 답할 수 있는 장면으로 끝맺는다. 사람과 장소의 이름은 꾸밈없이 그대로 쓴다.",
            },
        ],
        steady: {
            key: "등잔 심지",
            comment: "시간 세기",
            content:
                "이곳에서는 등잔 심지를 다듬는 횟수로 시간을 센다. 한 번 다듬고 다음에 다듬기까지가 한 시간쯤이다. 사람들은 다른 고장에서 시각을 말하듯 세 번 다듬기 전이라고 말한다. 심지를 너무 자주 다듬는 집은 조바심이 많다고 하고, 길게 내버려 두는 집은 무심하다고 한다.",
        },
        sentences: [
            "{N}에 대한 이야기는 작게 시작해서 전해질수록 커진다.",
            "나이 든 사람들은 {N}의 뜻이 지금과 전혀 달랐던 때를 기억한다.",
            "{N}에 관한 말은 사람마다 조금씩 다르다.",
            "아이들은 글을 배우기 전에 {N}에 대한 짧은 노래를 먼저 배운다.",
            "낯선 사람이 {N}에 대해 물으면 대개 어깨만 으쓱하고 말을 돌린다.",
            "{N}의 모습은 볼 때마다 다르다는 말이 있다.",
            "{N}에 대한 기록이 한때 있었지만 습기와 세월에 못 쓰게 되었다.",
            "무엇이 사실이든 {N}의 이름은 혹독한 겨울을 세 번 넘겼다.",
            "날씨가 바뀔 때 {N}의 이름을 부르면 운이 따른다고 믿는 사람도 있다.",
            "해가 진 뒤에는 {N}에 대해 말하지 않으려는 사람도 몇 있다.",
            "노래에서는 {N}의 이름이 늘 둘째 절에 나오고 첫째 절에는 나오지 않는다.",
            "누군가 {N}의 가치를 다시 보기까지 여러 해가 걸렸다.",
            "{N}의 일로 오랜 원한의 흐름이 바뀐 적이 있다는 소문이 있다.",
            "의심 많은 사람들도 {N}의 이야기가 필요할 때 꼭 나타난다는 점은 인정한다.",
            "여행기에는 {N}에 대한 글이 조심스럽고 조금 불안한 말투로 적혀 있다.",
            "{N}에 그런 평판을 처음 붙인 사람이 누구인지는 아무도 모른다.",
            "젊은 사람들은 {N}의 이야기를 가볍게 여기지만 어른들은 그렇지 않다.",
            "어려운 철이면 사람들은 {N}에 얽힌 이야기에 기대곤 한다.",
            "뒷방의 바랜 그림에는 잿빛 하늘 아래의 {N}의 모습이 담겨 있다.",
            "{N}에 대해 가장 잘 아는 사람들이 가장 말이 적다.",
        ],
        sentenceCount: [2, 6],
    },
};

/** A plain key and a text as `searchMatch` compares them: lower case, spaces removed. */
const compact = (text: string) => text.toLocaleLowerCase().replace(/ /g, "");

/** The keys of the story's generated keyword entries: the steady one, then every name. */
function storyLoreKeys(story: Pick<Story, "language" | "cast" | "places" | "items">): string[] {
    return [LORE_WORDS[story.language].steady.key, ...story.cast, ...story.places, ...story.items];
}

/** Throws when generated `text` holds one of `keys` other than `own`, as a plain key would match it. */
function holdsOnlyOwnKey(text: string, own: string | null, keys: readonly string[]): void {
    const compacted = compact(text);
    for (const key of keys) {
        if (key !== own && compacted.includes(compact(key))) {
            throw new Error(`Generated text holds the lore key "${key}": ${text}`);
        }
    }
}

/** The editor's default order, which every generated entry keeps. */
const DEFAULT_INSERT_ORDER = 100;

/**
 * A lorebook for the story's chat, the same for the same story: three always-active entries (the
 * world, its rules, the narrator's voice), one keyword entry whose key every reply holds, and one
 * keyword entry per cast member, place and item, keyed by its name. The names come and go with the
 * scenes, so the keyword entries turn on and off as a chat's would.
 *
 * - Every entry has the default insert order. Activation then keeps entries in lorebook order when the
 *   budget is short, so the always-active entries and the steady one, which come first, stay. It also
 *   sends them in reverse lorebook order, so with the setting off the keyword entries come first in the
 *   card and a change among them moves the always-active text behind them.
 * - An entry's text names only its own key. Activated text is scanned for keys too (recursive scanning
 *   is on by default), and an entry that named another would turn it on and multiply the churn. The
 *   generator throws when a text it could use holds another entry's key.
 * - No entry uses `@@probability`, which draws from `Math.random`.
 * - A plain key matches as a substring with spaces removed, so a key can match inside or across other
 *   words ("Chapel late" holds "Pell"). The story's sentences hold these keys only where they name the
 *   entry, in English and in Korean; `storyKeyMatches` lists every match of a key for that check.
 */
export function generateStoryLorebook(
    story: Pick<Story, "language" | "seed" | "cast" | "places" | "items">,
): loreBook[] {
    const words = LORE_WORDS[story.language];
    const entry = (fields: Pick<loreBook, "key" | "comment" | "content" | "alwaysActive">): loreBook => ({
        secondkey: "",
        insertorder: DEFAULT_INSERT_ORDER,
        mode: "normal",
        selective: false,
        ...fields,
    });
    const book: loreBook[] = words.constants.map((constant) => entry({ key: "", alwaysActive: true, ...constant }));
    book.push(entry({ alwaysActive: false, ...words.steady }));

    const names = [...story.cast, ...story.places, ...story.items];
    const keys = storyLoreKeys(story);
    for (const constant of words.constants) {
        holdsOnlyOwnKey(constant.content, null, keys);
    }
    holdsOnlyOwnKey(words.steady.content, words.steady.key, keys);

    const [least, most] = words.sentenceCount;
    names.forEach((name, index) => {
        // Every sentence is checked, picked or not, so no seed can pick one that names another entry.
        const sentences = words.sentences.map((sentence) => sentence.replaceAll("{N}", name));
        for (const sentence of sentences) {
            holdsOnlyOwnKey(sentence, name, keys);
        }
        const random = sfc32(story.seed, index + 1, 0x9e3779b9, 0x85ebca6b);
        for (let i = 0; i < 12; i++) {
            random();
        }
        for (let i = sentences.length - 1; i > 0; i--) {
            const j = Math.floor(random() * (i + 1));
            [sentences[i], sentences[j]] = [sentences[j], sentences[i]];
        }
        const count = Math.min(sentences.length, least + Math.floor(random() * (most - least + 1)));
        book.push(
            entry({ key: name, comment: name, content: sentences.slice(0, count).join(" "), alwaysActive: false }),
        );
    });
    return book;
}

/** The parts of a description's sentences: every subject goes with every predicate and every aside. */
type DescriptionWords = {
    subjects: string[];
    predicates: string[];
    asides: string[];
    sentence: (subject: string, predicate: string, aside: string) => string;
};

const DESCRIPTION_WORDS: Record<StoryLanguage, DescriptionWords> = {
    en: {
        subjects: [
            "The salt roads",
            "The terraced hills",
            "The fishing towns",
            "The inland farms",
            "The cliff paths",
            "The tide flats",
            "The reed beds",
            "The stone quays",
            "The upland pastures",
            "The ferry landings",
        ],
        predicates: [
            "are older than any record",
            "change little from year to year",
            "look different after every storm",
            "are known by several names",
            "draw few visitors in winter",
            "lie a day's walk apart",
            "are marked on few charts",
            "smell of salt and smoke",
            "are quiet before dawn",
            "fill with fog in autumn",
        ],
        asides: [
            ", as the old songs say",
            ", though nobody agrees why",
            ", or so travelers report",
            ", and the people there take pride in that",
            ", which suits those who live nearby",
            ", whatever the season",
            ", at least in living memory",
            ", according to the ferry crews",
            ", and nobody minds",
            ", to the surprise of newcomers",
        ],
        sentence: (subject, predicate, aside) => `${subject} ${predicate}${aside}.`,
    },
    ko: {
        subjects: [
            "소금길은",
            "계단식 언덕은",
            "고기잡이 마을은",
            "내륙의 밭은",
            "벼랑길은",
            "갯벌은",
            "갈대밭은",
            "돌 부두는",
            "고지대 목초지는",
            "나루터는",
        ],
        predicates: [
            "어떤 기록보다도 오래되었다",
            "해가 바뀌어도 거의 달라지지 않는다",
            "폭풍이 지날 때마다 달라 보인다",
            "여러 이름으로 불린다",
            "겨울에는 찾는 사람이 드물다",
            "서로 하룻길씩 떨어져 있다",
            "해도에는 거의 실려 있지 않다",
            "소금과 연기 냄새가 난다",
            "새벽 전에는 고요하다",
            "가을이면 안개로 가득 찬다",
        ],
        asides: [
            "옛 노래에 따르면",
            "까닭은 아무도 모르지만",
            "길손들의 말로는",
            "그곳 사람들이 자랑하듯",
            "가까이 사는 사람들에게는 다행히도",
            "철이 바뀌어도",
            "적어도 기억하는 한",
            "뱃사공들의 말로는",
            "누가 뭐라 해도",
            "새로 온 사람들은 놀라지만",
        ],
        sentence: (subject, predicate, aside) => `${aside} ${subject} ${predicate}.`,
    },
};

/**
 * A character description of about `tokens` tokens for the story's chat, in its language: plain
 * sentences about the country the narrator tells of, the same for the same story, size and `count`.
 * Sentences are added, in an order the story's seed fixes, until `count` of the text reaches `tokens`.
 * Zero or less gives an empty description.
 *
 * Lore activation does not scan the description. The sentences still hold none of the generated
 * lorebook's keys, so the text stays apart from what the entries are about; every sentence the
 * generator could use is checked, picked or not.
 */
export async function generateStoryDescription(
    story: Pick<Story, "language" | "seed" | "cast" | "places" | "items">,
    tokens: number,
    count: (text: string) => Promise<number>,
): Promise<string> {
    if (!(tokens > 0)) {
        return "";
    }
    const words = DESCRIPTION_WORDS[story.language];
    const keys = storyLoreKeys(story);
    const sentences: string[] = [];
    for (const subject of words.subjects) {
        for (const predicate of words.predicates) {
            for (const aside of words.asides) {
                const sentence = words.sentence(subject, predicate, aside);
                holdsOnlyOwnKey(sentence, null, keys);
                sentences.push(sentence);
            }
        }
    }
    const random = sfc32(story.seed, 0x7f4a7c15, 0x9e3779b9, 0x85ebca6b);
    for (let i = 0; i < 12; i++) {
        random();
    }
    for (let i = sentences.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1));
        [sentences[i], sentences[j]] = [sentences[j], sentences[i]];
    }
    let text = "";
    for (const sentence of sentences) {
        text = text === "" ? sentence : `${text} ${sentence}`;
        if ((await count(text)) >= tokens) {
            return text;
        }
    }
    throw new Error(`A generated description holds at most ${await count(text)} tokens; ${tokens} were asked for`);
}

/**
 * Where each plain key of `lorebook` matches in the story's messages, as activation would match it:
 * per key, the number of messages it matches in and the distinct text around each match. For checking
 * that a key matches only where the story names it.
 */
export function storyKeyMatches(
    story: Pick<Story, "turns">,
    lorebook: readonly Pick<loreBook, "key" | "alwaysActive" | "useRegex">[],
): { key: string; messages: number; contexts: string[] }[] {
    const texts = story.turns.flatMap((turn) => [turn.user, turn.char]).map(compact);
    const result: { key: string; messages: number; contexts: string[] }[] = [];
    for (const entry of lorebook) {
        if (entry.alwaysActive || entry.useRegex) continue;
        for (const key of entry.key
            .split(",")
            .map((part) => part.trim())
            .filter(Boolean)) {
            const needle = compact(key);
            const contexts = new Set<string>();
            let messages = 0;
            for (const text of texts) {
                let at = text.indexOf(needle);
                if (at !== -1) messages++;
                while (at !== -1) {
                    contexts.add(text.slice(Math.max(0, at - 6), at + needle.length + 6));
                    at = text.indexOf(needle, at + 1);
                }
            }
            result.push({ key, messages, contexts: [...contexts] });
        }
    }
    return result;
}

// ---------------------------------------------------------------------------------------------
// Activation

/**
 * Shared `activateLore` over a job projection, wired as `activateJobLore` (`server/src/lua/bindings.ts`)
 * wires it: the owner's lorebook and the chat as `db` holds them, the chat's variables for the keep and
 * don't-activate flags, real CBS for an entry's token count, real token counts, and the seeded
 * `pickHashRand`. A regex key is tested in this thread. The projection has no modules.
 */
function replayLoreActivation(arg: {
    db: Database;
    owner: character;
    chat: Chat;
    userName: string;
    loreBookDepth: number;
    loreBookToken: number;
    count: (text: string) => Promise<number>;
}) {
    const chatRef = { chaId: arg.owner.chaId, chatId: arg.chat.id! };
    const selectedCharID = arg.db.characters.findIndex((entry) => entry?.chaId === arg.owner.chaId);
    const cbsHost = { ...createNodeCbsHost(arg.db, { selectedCharID }), pickHashRand };
    const evaluator = createCbsEvaluator(cbsHost);
    return {
        parse: evaluator.risuChatParser,
        activate: (options?: { stopOverBudget?: boolean }): Promise<LoreActivation> =>
            activateLore(
                {
                    character: arg.owner,
                    chat: arg.chat,
                    moduleLorebooks: [],
                    loreBookDepth: arg.loreBookDepth,
                    loreBookToken: arg.loreBookToken,
                    userName: arg.userName,
                    ...(options?.stopOverBudget === true ? { stopOverBudget: true } : {}),
                },
                {
                    findCharacterName: (id) => arg.db.characters.find((entry) => entry?.chaId === id)?.name,
                    getChatVar: (key) => cbsHost.getChatVar(key, chatRef),
                    setChatVar: (key, value) => cbsHost.setChatVar(key, value, chatRef),
                    pickHashRand,
                    parseCBS: (text) => evaluator.risuChatParser(text, { chara: arg.owner, chatRef }),
                    tokenize: arg.count,
                    testRegex: (pattern, flags, text) => new RegExp(pattern, flags).test(text),
                },
            ),
    };
}

/** The identities of the active keyword entries that the `lorebook` card holds with the setting off. */
function activeKeywordEntries(activation: LoreActivation): string[] {
    const identities = loreEntryIdentities(activation.scanned);
    return activation.actives
        .filter((active) => active.pos === "" && active.inject === null && !active.constant)
        .map((active) => identities[active.entry])
        .sort();
}

/**
 * Whether `overBudget` applies to a send, as `loreSnapshotReasons` decides it: the budget pass's total
 * plus the tokens of the previous card's entries that were scanned but are not active, against the
 * budget. Without a previous snapshot the card is built anew and the question does not arise.
 */
function overBudgetApplies(activation: LoreActivation, previous: LoreSnapshot | undefined): boolean {
    if (!previous) {
        return false;
    }
    const identities = loreEntryIdentities(activation.scanned);
    const active = new Set(activation.actives.map((entry) => entry.entry));
    const inactive = new Set(identities.filter((_identity, index) => !active.has(index)));
    let retained = 0;
    for (const slot of previous.slots) {
        if (inactive.has(slot.entry)) {
            retained += slot.tokens;
        }
    }
    return activation.budget.used + retained > activation.budget.limit;
}

/**
 * The lore budget each turn of the story would use with nothing left out: activation alone over the
 * chat as it stands at each send, with an unlimited budget. A caller picks a budget that is short on a
 * chosen share of the turns from it.
 */
export async function measureLoreDemand(
    options: Pick<
        LoreReplayOptions,
        "language" | "turns" | "seed" | "lorebook" | "loreScanDepth" | "tokenizers" | "tokenizerFamily"
    > = {},
): Promise<number[]> {
    const story = generateStory({
        language: options.language ?? "ko",
        turns: options.turns ?? 30,
        seed: options.seed ?? 1,
    });
    const family: TokenizerFamily = options.tokenizerFamily ?? "claude";
    const ownTokenizers = options.tokenizers === undefined;
    const tokenizers = memoizeCounts(options.tokenizers ?? createTokenizers({ rootDir: REPO_ROOT }));
    const persona = { id: "persona", name: story.names.persona, icon: "", personaPrompt: "" };
    const chat = { id: CHAT_ID, fmIndex: -1, message: [], bindedPersona: persona.id } as unknown as Chat;
    const owner = {
        chaId: CHARACTER_ID,
        type: "character",
        name: story.names.character,
        firstMessage: story.names.greeting,
        globalLore: options.lorebook ?? generateStoryLorebook(story),
        chats: [chat],
        chatPage: 0,
    } as unknown as character;
    const db = { characters: [owner], personas: [persona] } as unknown as Database;
    const { activate } = replayLoreActivation({
        db,
        owner,
        chat,
        userName: persona.name,
        loreBookDepth: options.loreScanDepth ?? 5,
        loreBookToken: Number.MAX_SAFE_INTEGER,
        count: (text) => tokenizers.count(family, text),
    });
    try {
        const demand: number[] = [];
        for (const turn of story.turns) {
            chat.message.push({ chatId: turn.userId, role: "user", data: turn.user });
            demand.push((await activate()).budget.used);
            chat.message.push({ chatId: turn.charId, role: "char", data: turn.char });
        }
        return demand;
    } finally {
        if (ownTokenizers) {
            await tokenizers.inner.dispose();
        }
    }
}

// ---------------------------------------------------------------------------------------------
// The replay

/** `tokenizers` with each count taken once: every lane counts the same history on every turn. */
function memoizeCounts(inner: Tokenizers): Tokenizers & { inner: Tokenizers } {
    const counts = new Map<string, Promise<number>>();
    return {
        inner,
        encode: (family, text, signal) => inner.encode(family, text, signal),
        count: (family, text, signal) => {
            const key = `${family}\0${text}`;
            let count = counts.get(key);
            if (!count) {
                count = inner.count(family, text, signal);
                counts.set(key, count);
                // A failed or aborted count is not kept.
                count.catch(() => counts.delete(key));
            }
            return count;
        },
        // The caller of `memoizeCounts` owns `inner` and disposes it.
        dispose: async () => {},
    };
}

function sha256(text: string): string {
    return createHash("sha256").update(text, "utf8").digest("hex");
}

type LaneState = {
    lane: LoreReplayLane;
    placementStore: StructuredMemoryPlacementStore;
    loreStore: LoreSnapshotStore;
    /** The lane's chat variables, which its sends read and write in place of the stored chat's. */
    scriptstate: Chat["scriptstate"] | undefined;
    pools: Record<CacheProvider, PromptCachePool>;
    /** Sends since the card was last rebuilt. */
    reuses: number;
    turns: LoreReplayLaneTurn[];
    comparisons: Record<CacheProvider, PromptComparisonResult[]>;
};

/**
 * Replays the story with a lorebook under each lane's lore cache mode. One store, one writer pass per
 * turn; every lane assembles the same turn with its own state and differs from the others only in
 * what its `LoreReplayLane` says. The result holds counts, hashes and identities, never prompt text.
 */
export async function runLoreReplay(options: LoreReplayOptions = {}): Promise<LoreReplayResult> {
    const language: StoryLanguage = options.language ?? "ko";
    const turns = options.turns ?? 30;
    const seed = options.seed ?? 1;
    const maxContext = options.maxContext ?? 131072;
    const maxResponse = options.maxResponse ?? 400;
    const automaticCachePoint = options.automaticCachePoint ?? true;
    const models: Record<CacheProvider, string> = {
        anthropic: options.models?.anthropic ?? "claude-sonnet-4-5",
        openai: options.models?.openai ?? "gpt-4.1",
    };
    const tokenizerFamily: TokenizerFamily = options.tokenizerFamily ?? "claude";
    const turnIntervalMs = Math.max(0, Math.floor(options.turnIntervalMs ?? 30_000));
    const session = options.session
        ? {
              turns: Math.max(1, Math.floor(options.session.turns)),
              pauseMs: Math.max(0, Math.floor(options.session.pauseMs)),
          }
        : null;
    const structuredMemory = options.structuredMemory ?? true;
    const providerCacheLifetimeMs = Math.max(0, options.providerCacheLifetimeMs ?? DEFAULT_LORE_CACHE_TTL_MS);
    const assumedCacheLifetimeMs = Math.max(0, options.assumedCacheLifetimeMs ?? DEFAULT_LORE_CACHE_TTL_MS);
    const anthropicLookbackBlocks = Math.max(0, Math.floor(options.anthropicLookbackBlocks ?? 20));
    const loreBudgetTokens = options.loreBudgetTokens ?? 8000;
    const loreScanDepth = options.loreScanDepth ?? 5;
    const lanes = (options.lanes ?? DEFAULT_LORE_REPLAY_LANES).map((lane) => ({ ...lane }));
    if (lanes.length === 0) {
        throw new Error("A lore replay needs at least one lane");
    }
    for (const lane of lanes) {
        if (lane.forcedRebuildEvery !== undefined) {
            if (lane.mode !== "snapshot") {
                throw new Error(`Lane ${lane.name}: only a snapshot lane can force rebuilds`);
            }
            if (!Number.isSafeInteger(lane.forcedRebuildEvery) || lane.forcedRebuildEvery < 1) {
                throw new Error(`Lane ${lane.name}: forcedRebuildEvery must be a positive integer`);
            }
        }
    }
    const loreEdits = options.loreEdits ?? [];
    const characterDescription = options.characterDescription ?? "";
    let characterDescriptionTokens = 0;

    const ownTokenizers = options.tokenizers === undefined;
    const tokenizers = memoizeCounts(options.tokenizers ?? createTokenizers({ rootDir: REPO_ROOT }));
    const world = createReplayWorld({
        language,
        turns,
        seed,
        maxContext,
        maxResponse,
        automaticCachePoint,
        tokenizerFamily,
        memoryMaxTokens: options.memoryMaxTokens,
        windowTurns: options.windowTurns,
        useDynamicSlot: options.useDynamicSlot,
        dir: options.dir,
        tokenizers,
    });
    const { story, clock, store, kind, replace, appendMessage, recordBefore, effectiveStructured } = world;

    const lorebook = (options.lorebook ?? generateStoryLorebook(story)).map((entry) => ({ ...entry }));
    for (const edit of loreEdits) {
        if (!lorebook[edit.entry]) {
            throw new Error(`A lore edit names entry ${edit.entry}, and the lorebook has ${lorebook.length}`);
        }
    }
    const writeCharacter = (update: (data: Record<string, unknown>) => Record<string, unknown>) => {
        const record = store.get(kind("characters"), CHARACTER_ID)!;
        store.put(kind("characters"), CHARACTER_ID, update(record.data as Record<string, unknown>), record.revision);
    };

    const providerTokenizers = {
        anthropic: memoizePromptTokenizer(makeProviderTokenizer(tokenizers, "claude")),
        openai: memoizePromptTokenizer(makeProviderTokenizer(tokenizers, "o200k_base")),
    };
    const laneStates: LaneState[] = lanes.map((lane) => ({
        lane,
        placementStore: createPlacementStore({ now: () => clock.now }),
        loreStore: createLoreSnapshotStore({ now: () => clock.now }),
        scriptstate: undefined,
        pools: {
            anthropic: createPromptCachePool({
                provider: "anthropic",
                modelId: models.anthropic,
                tokenizer: providerTokenizers.anthropic,
                lifetimeMs: providerCacheLifetimeMs,
                anthropicLookbackBlocks,
            }),
            openai: createPromptCachePool({
                provider: "openai",
                modelId: models.openai,
                tokenizer: providerTokenizers.openai,
                lifetimeMs: providerCacheLifetimeMs,
            }),
        },
        reuses: 0,
        turns: [],
        comparisons: { anthropic: [], openai: [] },
    }));

    const assembleLane = async (state: LaneState, t: number, replayNow: number) => {
        const { lane } = state;
        const stored = world.loadScope();
        // The lane's mode is set on its own projection of the preset; the stored preset stays as it is.
        const promptSettings: PromptSettings = { ...stored.db.promptSettings };
        if (lane.mode === "off") {
            delete promptSettings.loreCacheMode;
        } else {
            promptSettings.loreCacheMode = lane.mode;
        }
        const scope = scopeWithPreset(stored, { ...stored.promptPreset, promptSettings });
        // The lane's own copy of the chat with the lane's variables, so nothing a lane sets reaches the
        // stored chat or another lane.
        const storedChat = scopeChat(scope)!;
        replaceScopeChat(scope, { ...storedChat, scriptstate: state.scriptstate ?? storedChat.scriptstate });
        const chat = scopeChat(scope)!;

        const loreScope: LoreSnapshotScope = {
            chaId: CHARACTER_ID,
            chatId: CHAT_ID,
            epoch: store.epoch(),
            modelKey: getGenerationModelString(scope.db),
            fmIndex: chat.fmIndex ?? -1,
        };
        const previous = state.loreStore.get(loreScope);
        const forcedRebuildAsked =
            lane.forcedRebuildEvery !== undefined &&
            previous !== undefined &&
            state.reuses >= lane.forcedRebuildEvery - 1;
        /** What the send's assembly read, set by the host services below. */
        const seen: { activation: LoreActivation | null; memoryRecords: string | null } = {
            activation: null,
            memoryRecords: null,
        };

        const { assembled, placementScope } = await assembleReplayTurn(world, {
            turn: t,
            replayNow,
            scope,
            placementStore: state.placementStore,
            placementPolicy: { estimatedCacheTtlMs: assumedCacheLifetimeMs },
            adaptHost: (host, context) => {
                const lore = replayLoreActivation({
                    db: context.scope.db,
                    owner: context.owner,
                    chat: context.chat,
                    userName: context.scope.effectivePersona.name,
                    loreBookDepth: context.scope.db.loreBookDepth,
                    loreBookToken: context.scope.db.loreBookToken,
                    count: (text) => tokenizers.count(tokenizerFamily, text),
                });
                const records = host.memoryJob.structuredMemory.records;
                return {
                    ...host,
                    parse: (text, arg) => lore.parse(text, { ...arg, chatRef: arg?.chatRef ?? host.chatRef }),
                    activateLore: async (settings) => (seen.activation = await lore.activate(settings)),
                    memoryJob: {
                        ...host.memoryJob,
                        structuredMemory: {
                            ...host.memoryJob.structuredMemory,
                            records: () => {
                                const read = records();
                                seen.memoryRecords = sha256(JSON.stringify(read));
                                return read;
                            },
                        },
                    },
                    // As the runner hands it over: the lane's last committed snapshot, the assumed lifetime
                    // and the send's time. A send that rebuilds for cost alone gets a lifetime that has passed.
                    lorePlacement: {
                        previous,
                        ttlMs: forcedRebuildAsked ? 1 : assumedCacheLifetimeMs,
                        now: replayNow,
                    },
                };
            },
        });
        state.scriptstate = chat.scriptstate;

        // Both commits as after a reply that succeeded, timed at the request's start.
        if (assembled.memoryPlacement) {
            state.placementStore.commit(placementScope, { ...assembled.memoryPlacement, committedAt: replayNow });
        }
        if (assembled.lorePlacement) {
            state.loreStore.commit(loreScope, { ...assembled.lorePlacement, committedAt: replayNow });
        }

        const report = assembled.generationInfo.context;
        const activation = seen.activation;
        if (!report || !activation) {
            throw new Error(`Turn ${t} of lane ${lane.name} has no context report or no lore activation`);
        }
        const cache = report.lore.cache ?? null;
        if ((cache?.mode ?? "off") !== lane.mode) {
            throw new Error(`Lane ${lane.name} asked for ${lane.mode} and turn ${t} placed ${cache?.mode ?? "off"}`);
        }
        const reason = cache?.reason ?? null;
        state.reuses = reason !== null ? 0 : state.reuses + 1;
        const elapsed = previous ? Math.max(0, replayNow - previous.committedAt) : 0;
        const overBudget = lane.mode === "snapshot" && overBudgetApplies(activation, previous);
        // The other reasons that would have rebuilt the card on this send, as far as they show here.
        const dueAnyway =
            (assumedCacheLifetimeMs > 0 && elapsed >= assumedCacheLifetimeMs) ||
            Boolean(assembled.memoryPlacement?.longTermRebuilt ?? assembled.memoryPlacement?.rebuilt) ||
            overBudget;
        const forcedRebuild = forcedRebuildAsked && reason === "expired" && !dueAnyway;

        const entryCategories = classifyPromptEntries(assembled.formated);
        const snapshot: PromptSnapshot = {
            formated: assembled.formated.map((entry) => ({ ...entry })),
            entryCategories,
        };
        const leading = entryCategories.findIndex((category) => category !== "static");
        const leadingStatic = sha256(
            JSON.stringify(
                assembled.formated
                    .slice(0, leading === -1 ? assembled.formated.length : leading)
                    .map(({ role, content }) => [role, content]),
            ),
        );
        const providers = {} as Record<CacheProvider, LoreReplayProviderTurn>;
        for (const provider of PROVIDERS) {
            const sent = await state.pools[provider].request(snapshot, replayNow, t);
            const metrics = sent.comparison.tokenMetrics;
            state.comparisons[provider].push(sent.comparison);
            providers[provider] = {
                cold: sent.cold,
                liveEntries: sent.liveEntries,
                baselineTurn: sent.baselineTag,
                baselineAgeMs: sent.baselineAgeMs,
                totalInputTokens: metrics.totalInputTokens,
                matchedPrefixTokens: metrics.matchedPrefixTokens,
                cacheReadTokens: metrics.cacheReadTokens,
                cacheWriteTokens: metrics.cacheWriteTokens,
                uncachedInputTokens: metrics.uncachedInputTokens,
                cacheHit: metrics.cacheHit,
                firstBreakCategory: metrics.firstBreakCategory,
                totalUsd: sent.comparison.cost?.totalUsd ?? null,
            };
        }

        state.turns.push({
            turn: t,
            at: replayNow,
            promptEntryCount: assembled.formated.length,
            lore: {
                budgetUsed: report.lore.budgetUsed,
                budget: report.lore.budget,
                rejectedCount: report.lore.rejectedCount,
                rejectedTokens: report.lore.rejectedTokens,
                active: report.lore.active,
                cache: cache
                    ? { mode: cache.mode, card: cache.card, retained: cache.retained, tail: cache.tail, reason }
                    : null,
            },
            overBudget,
            forcedRebuildAsked,
            forcedRebuild,
            activeKeywordEntries: activeKeywordEntries(activation),
            history: { total: report.history.total, kept: report.history.kept },
            leadingStatic,
            memoryRecords: seen.memoryRecords,
            prefixRebuilt: assembled.memoryPlacement?.rebuilt ?? false,
            compactionCount: assembled.memoryPlacement?.compactionCount ?? 0,
            rawBufferTrimmed: assembled.memoryPlacement?.rawBufferTrimmed ?? false,
            rawBufferTokens: assembled.memoryPlacement?.rawBufferTokens ?? 0,
            coalescedReason: assembled.memoryPlacement?.coalescedMaintenance?.reason ?? null,
            estimatedTtlExpired: assembled.memoryPlacement?.cacheExpiryEstimate?.expired ?? false,
            providers,
        });
    };

    try {
        replace("providers", (providers: Record<string, unknown>) => ({
            ...providers,
            loreBookToken: loreBudgetTokens,
        }));
        replace("memoryTranslateMedia", (section: Record<string, unknown>) => ({
            ...section,
            loreBookDepth: loreScanDepth,
            preferDynamicSlot: options.useDynamicSlot ?? true,
        }));
        replace("presets", (presets: Record<string, unknown>[]) => {
            const baseTemplate = structuredClone(options.promptTemplate ?? prebuiltPresets.OAI2.promptTemplate);
            const promptTemplate =
                options.useDynamicSlot === false && Array.isArray(baseTemplate)
                    ? baseTemplate.filter((item) => item.type !== "dynamic")
                    : baseTemplate;
            return [
                {
                    ...presets[0],
                    promptTemplate,
                },
            ];
        });
        // The memory step runs for a chat whose character has the memory toggle on (`chatMemoryEnabled`).
        writeCharacter((data) => ({
            ...data,
            desc: characterDescription,
            globalLore: lorebook.map((entry) => ({ ...entry })),
            supaMemory: structuredMemory,
            ...(options.loreSettings ? { loreSettings: options.loreSettings } : {}),
        }));
        // Registered after the writes above. Production clears both stores for an invalidated chat.
        store.onChatInvalidated((notice) => {
            for (const state of laneStates) {
                state.placementStore.invalidateChat(notice.characterId, notice.id);
                state.loreStore.invalidateChat(notice.characterId, notice.id);
            }
        });

        if (characterDescription !== "") {
            characterDescriptionTokens = await tokenizers.count(tokenizerFamily, characterDescription);
        }

        let replayNow = 1_000_000;
        for (let t = 1; t <= turns; t++) {
            const turn = story.turns[t - 1];
            if (t > 1) {
                replayNow += session && (t - 1) % session.turns === 0 ? session.pauseMs : turnIntervalMs;
            }
            clock.now = Math.max(clock.now, replayNow);
            const edits = loreEdits.filter((edit) => edit.turn === t);
            if (edits.length > 0) {
                for (const edit of edits) {
                    lorebook[edit.entry] = { ...lorebook[edit.entry], ...edit.patch };
                }
                writeCharacter((data) => ({ ...data, globalLore: lorebook.map((entry) => ({ ...entry })) }));
            }
            appendMessage({ chatId: turn.userId, role: "user", data: turn.user });

            for (const state of laneStates) {
                await assembleLane(state, t, replayNow);
            }

            appendMessage({ chatId: turn.charId, role: "char", data: turn.char });
            // Live play confirms turns prior to the latest user message after the turn's reply finishes.
            if (structuredMemory && t >= 2) {
                await recordBefore(turn.userId);
            }
        }
    } finally {
        await world.dispose();
        if (ownTokenizers) {
            await tokenizers.inner.dispose();
        }
    }

    const first = laneStates[0].turns;
    return {
        conditions: {
            language,
            turns,
            seed,
            maxContext,
            maxResponse,
            memoryMaxTokens: options.memoryMaxTokens ?? null,
            structuredMemory,
            windowTurns: effectiveStructured.windowTurns,
            useDynamicSlot: options.useDynamicSlot ?? true,
            automaticCachePoint,
            models,
            tokenizerFamily,
            turnIntervalMs,
            session,
            providerCacheLifetimeMs,
            assumedCacheLifetimeMs,
            anthropicLookbackBlocks,
            loreBudgetTokens,
            loreScanDepth,
            lorebook: {
                entries: lorebook.length,
                alwaysActive: lorebook.filter((entry) => entry.alwaysActive).length,
                generated: options.lorebook === undefined,
            },
            loreEdits: loreEdits.map((edit) => ({
                turn: edit.turn,
                entry: edit.entry,
                fields: Object.keys(edit.patch).sort(),
            })),
            characterDescriptionTokens,
        },
        churn: summarizeChurn(laneStates.map((state) => state.turns)),
        memoryRecordsIdentical: laneStates.every((state) =>
            state.turns.every((row, index) => row.memoryRecords === first[index].memoryRecords),
        ),
        lanes: laneStates.map((state) => ({
            lane: state.lane,
            summary: summarizeLane(state, models),
            turns: state.turns,
        })),
    };
}

function summarizeChurn(lanes: readonly (readonly LoreReplayLaneTurn[])[]): LoreChurn {
    const rows = lanes[0].map((row) => row.activeKeywordEntries);
    const active = rows.map((entries) => entries.length);
    const turnedOn: number[] = [];
    const turnedOff: number[] = [];
    const runs: number[] = [];
    const open = new Map<string, number>();
    rows.forEach((entries, index) => {
        const now = new Set(entries);
        if (index > 0) {
            const before = new Set(rows[index - 1]);
            turnedOn.push(entries.filter((entry) => !before.has(entry)).length);
            turnedOff.push(rows[index - 1].filter((entry) => !now.has(entry)).length);
        }
        for (const [entry, length] of open) {
            if (!now.has(entry)) {
                runs.push(length);
                open.delete(entry);
            }
        }
        for (const entry of entries) {
            open.set(entry, (open.get(entry) ?? 0) + 1);
        }
    });
    runs.push(...open.values());
    return {
        avgActive: average(active),
        medianActive: safeMedian(active),
        maxActive: active.reduce((max, value) => Math.max(max, value), 0),
        avgTurnedOn: average(turnedOn),
        avgTurnedOff: average(turnedOff),
        turnsWithChange: turnedOn.filter((on, index) => on + turnedOff[index] > 0).length,
        medianRunLength: safeMedian(runs),
        lanesAgree: lanes.every((lane) =>
            lane.every((row, index) => row.activeKeywordEntries.join("\n") === rows[index].join("\n")),
        ),
    };
}

function summarizeLane(state: LaneState, models: Record<CacheProvider, string>): LoreReplayLaneSummary {
    const { lane, turns } = state;
    const snapshot = lane.mode === "snapshot";
    const reported = turns.filter((row) => row.lore.cache !== null);
    const providers = {} as Record<CacheProvider, LoreReplayProviderSummary>;
    for (const provider of PROVIDERS) {
        const all = state.comparisons[provider];
        const warm = all.filter((_comparison, index) => !turns[index].providers[provider].cold);
        const readOver = (rows: readonly LoreReplayLaneTurn[]) => ({
            turns: rows.length,
            avgReadTokens: average(rows.map((row) => row.providers[provider].cacheReadTokens)),
        });
        providers[provider] = {
            ...summarizeProviderComparisons(provider, models[provider], all, warm),
            coldTurns: all.length - warm.length,
            readOnRebuild: snapshot ? readOver(turns.filter((row) => row.lore.cache?.reason != null)) : null,
            readOnReuse: snapshot ? readOver(turns.filter((row) => row.lore.cache?.reason == null)) : null,
        };
    }
    let rebuilds: Record<ContextLoreCacheReason, number> | null = null;
    if (snapshot) {
        rebuilds = Object.fromEntries(CONTEXT_LORE_CACHE_REASONS.map((reason) => [reason, 0])) as Record<
            ContextLoreCacheReason,
            number
        >;
        for (const row of turns) {
            const reason = row.lore.cache?.reason;
            if (reason) {
                rebuilds[reason]++;
            }
        }
    }
    const range = (pick: (cache: NonNullable<LoreReplayLaneTurn["lore"]["cache"]>) => number) =>
        reported.length > 0 ? rangeStats(reported.map((row) => pick(row.lore.cache!))) : null;
    return {
        turnsReplayed: turns.length,
        providers,
        rebuilds,
        reuses: snapshot ? turns.filter((row) => row.lore.cache?.reason == null).length : null,
        forcedRebuildsAsked: turns.filter((row) => row.forcedRebuildAsked).length,
        forcedRebuilds: turns.filter((row) => row.forcedRebuild).length,
        overBudgetTurns: snapshot ? turns.filter((row) => row.overBudget).length : null,
        budgetRejectionTurns: turns.filter((row) => row.lore.rejectedCount > 0).length,
        cardTokens: range((cache) => cache.card),
        retainedTokens: range((cache) => cache.retained),
        tailTokens: range((cache) => cache.tail),
        partialHistoryTurns: turns.filter((row) => row.history.kept < row.history.total).length,
        leadingStaticChanges: turns.filter(
            (row, index) => index > 0 && row.leadingStatic !== turns[index - 1].leadingStatic,
        ).length,
        prefixRebuilds: turns.filter((row) => row.prefixRebuilt).length,
    };
}
