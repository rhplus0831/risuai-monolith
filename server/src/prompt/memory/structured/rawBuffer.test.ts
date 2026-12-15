// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Message } from "../../../../../shared/database.ts";
import { createHypaV3Preset } from "../../../../../shared/hypaV3Presets.ts";
import type { OpenAIChat } from "../../../../../shared/openai.ts";
import type { MemoryEvent, MemoryGreetingSource, MemoryPage } from "../../../../../shared/structuredMemory.ts";
import { greetingSourceHash, messageSourceHash } from "../../../data/memoryStore.ts";
import type { MemoryTokenizer } from "../host.ts";
import { coveredMessages, rawWindow, type ReadEntry } from "./lanes.ts";
import { DEFAULT_PLACEMENT_POLICY, type PlacementPolicy, type PlacementSnapshot } from "./placementState.ts";
import {
    entryAnchorId,
    firstRawAnchorId,
    RAW_BUFFER_GREETING_ANCHOR,
    selectRawBuffer,
    yieldBufferedCovered,
} from "./rawBuffer.ts";
import { readEntries, selectMemory, type MemorySelectionInput } from "./step.ts";
import { event, harness, page, section } from "./tests/retrieveHarness.ts";

const charTokenizer: MemoryTokenizer = { tokenizeChat: async ({ content }) => content.length };

function makeMessages(spec: readonly { id: string; role: "user" | "char"; text: string }[]): {
    messages: Message[];
    history: OpenAIChat[];
    entries: ReadEntry[];
} {
    const messages: Message[] = spec.map(({ id, role, text }) => ({ chatId: id, role, data: text }));
    const history: OpenAIChat[] = spec.map(({ id, role, text }) => ({
        role: role === "user" ? "user" : "assistant",
        content: text,
        memo: id,
    }));
    const entries = readEntries(history, messages);
    return { messages, history, entries };
}

function makeEventFor(
    id: string,
    messages: readonly Message[],
    sourceIds: readonly string[],
    overrides: Partial<MemoryEvent> = {},
): MemoryEvent {
    const byId = new Map(messages.map((message, index) => [message.chatId!, { message, index }]));
    return event(id, [...sourceIds], {
        createdRevision: 1,
        sources: sourceIds.map((messageId) => {
            const found = byId.get(messageId)!;
            return { messageId, index: found.index, hash: messageSourceHash(found.message) };
        }),
        ...overrides,
    });
}

function makeSelectionInput(overrides: {
    messages: Message[];
    history: OpenAIChat[];
    prefixChats?: OpenAIChat[];
    greeting?: MemoryGreetingSource | null;
    windowTurns?: number;
    volatileBeforeLastUser?: boolean;
    maxContextTokens?: number;
    memoryBudgetTokens?: number;
    extraTokens?: number;
    continueMessageId?: string;
    laneTargets?: { flow: number; pages: number; events: number; evidence: number; threads: number };
    flowEvents?: number;
    flowKeyLineEvents?: number;
    placement?: MemorySelectionInput["placement"];
    embeddings?: MemorySelectionInput["host"]["embeddings"];
}): MemorySelectionInput {
    const prefixChats = overrides.prefixChats ?? [];
    const chats = [...prefixChats, ...overrides.history];
    const historyStart = prefixChats.length;
    const entries = readEntries(overrides.history, overrides.messages, overrides.greeting ?? null);
    const currentTokens = (overrides.extraTokens ?? 0) + chats.reduce((sum, chat) => sum + chat.content.length, 0);
    const preset = createHypaV3Preset(
        "RawBufferTest",
        {
            budgetMode: "tokens",
            memoryBudgetTokens: overrides.memoryBudgetTokens ?? 600,
            lookaheadHeadroomTokens: 0,
            extraSummarizationTokens: 0,
            structured: {
                windowTurns: overrides.windowTurns ?? 1,
                laneSplit: "manual",
                flowEvents: overrides.flowEvents ?? 5,
                flowKeyLineEvents: overrides.flowKeyLineEvents ?? 1,
                laneTargets: overrides.laneTargets ?? { flow: 400, pages: 0, events: 0, evidence: 0, threads: 0 },
                volatileBeforeLastUser: overrides.volatileBeforeLastUser ?? true,
            },
        },
        "raw-buffer-test",
    );
    const h = harness();
    return {
        host: {
            db: { ...h.host.db, maxResponse: 0 },
            embeddings: overrides.embeddings ?? h.host.embeddings,
            fence: h.host.fence,
        },
        settings: preset.settings,
        tokenizer: charTokenizer,
        chats,
        historyStart,
        entries,
        messages: overrides.messages,
        currentTokens,
        maxContextTokens: overrides.maxContextTokens ?? 10000,
        continueMessageId: overrides.continueMessageId,
        tooMuchToken: "TOO_MUCH",
        ...(overrides.placement ? { placement: overrides.placement } : {}),
    };
}

describe("selectRawBuffer", () => {
    // 3 completed turns + trailing user: windowTurns=1 protects [m5(u), m6(c), m7(u)] (start = 4).
    const threeCompletedTurns = makeMessages([
        { id: "m1", role: "user", text: "u1".padEnd(20, ".") },
        { id: "m2", role: "char", text: "c1".padEnd(20, ".") },
        { id: "m3", role: "user", text: "u2".padEnd(20, ".") },
        { id: "m4", role: "char", text: "c2".padEnd(20, ".") },
        { id: "m5", role: "user", text: "u3".padEnd(20, ".") },
        { id: "m6", role: "char", text: "c3".padEnd(20, ".") },
        { id: "m7", role: "user", text: "latest" },
    ]);

    it("returns an empty buffer identical to classic rawWindow on cold send with default low-water 0", async () => {
        const covered = coveredMessages([
            makeEventFor("e1", threeCompletedTurns.messages, ["m1", "m2"]),
            makeEventFor("e2", threeCompletedTurns.messages, ["m3", "m4"]),
        ]);
        const window = rawWindow(threeCompletedTurns.entries, { windowTurns: 1, covered });
        expect(window.start).toBe(4);
        expect([...window.dropped]).toEqual([0, 1, 2, 3]);

        const selection = await selectRawBuffer({
            entries: threeCompletedTurns.entries,
            history: threeCompletedTurns.history,
            window,
            previousAnchorId: undefined,
            policy: DEFAULT_PLACEMENT_POLICY,
            tokenizer: charTokenizer,
        });

        expect([...selection.buffered]).toEqual([]);
        expect([...selection.dropped]).toEqual([...window.dropped]);
        expect(selection.bufferedTokens).toBe(0);
        expect(selection.trimmed).toBe(false);
    });

    it("disables buffering when rawBufferMaxTokens is 0 or policy is disabled", async () => {
        const covered = coveredMessages([makeEventFor("e1", threeCompletedTurns.messages, ["m1", "m2"])]);
        const window = rawWindow(threeCompletedTurns.entries, { windowTurns: 1, covered });

        for (const policy of [
            { enabled: true, rawBufferMaxTokens: 0, rawBufferLowWaterTokens: 0 },
            { enabled: false, rawBufferMaxTokens: 4000, rawBufferLowWaterTokens: 100 },
        ] satisfies Pick<PlacementPolicy, "enabled" | "rawBufferMaxTokens" | "rawBufferLowWaterTokens">[]) {
            const selection = await selectRawBuffer({
                entries: threeCompletedTurns.entries,
                history: threeCompletedTurns.history,
                window,
                previousAnchorId: "m1",
                policy,
                tokenizer: charTokenizer,
            });
            expect([...selection.buffered]).toEqual([]);
            expect([...selection.dropped]).toEqual([...window.dropped]);
            expect(selection.bufferedTokens).toBe(0);
            expect(selection.trimmed).toBe(false);
        }
    });

    it("retains covered turns append-only up to rawBufferMaxTokens, then batch-trims to 0 or low-water keeping whole user/char pairs", async () => {
        const covered = coveredMessages([
            makeEventFor("e1", threeCompletedTurns.messages, ["m1", "m2"]),
            makeEventFor("e2", threeCompletedTurns.messages, ["m3", "m4"]),
        ]);
        const window = rawWindow(threeCompletedTurns.entries, { windowTurns: 1, covered });

        // Total covered tokens from anchor m1 = 4 * 20 = 80. Fits within 80 -> kept without trimming.
        const kept = await selectRawBuffer({
            entries: threeCompletedTurns.entries,
            history: threeCompletedTurns.history,
            window,
            previousAnchorId: "m1",
            policy: { enabled: true, rawBufferMaxTokens: 80, rawBufferLowWaterTokens: 0 },
            tokenizer: charTokenizer,
        });
        expect([...kept.buffered].sort((a, b) => a - b)).toEqual([0, 1, 2, 3]);
        expect([...kept.dropped]).toEqual([]);
        expect(kept.bufferedTokens).toBe(80);
        expect(kept.trimmed).toBe(false);

        // Crossing rawBufferMaxTokens=79 with lowWater=0 triggers a clean batch reset to window.start.
        const resetZero = await selectRawBuffer({
            entries: threeCompletedTurns.entries,
            history: threeCompletedTurns.history,
            window,
            previousAnchorId: "m1",
            policy: { enabled: true, rawBufferMaxTokens: 79, rawBufferLowWaterTokens: 0 },
            tokenizer: charTokenizer,
        });
        expect([...resetZero.buffered]).toEqual([]);
        expect([...resetZero.dropped].sort((a, b) => a - b)).toEqual([0, 1, 2, 3]);
        expect(resetZero.bufferedTokens).toBe(0);
        expect(resetZero.trimmed).toBe(true);

        // Non-zero lowWater=60 keeps the newest whole (m3, m4) pair (40 tokens) and does NOT split (m1, m2)
        // even though m2 alone (20 tokens) would have fit within 60!
        const keepPair = await selectRawBuffer({
            entries: threeCompletedTurns.entries,
            history: threeCompletedTurns.history,
            window,
            previousAnchorId: "m1",
            policy: { enabled: true, rawBufferMaxTokens: 79, rawBufferLowWaterTokens: 60 },
            tokenizer: charTokenizer,
        });
        expect([...keepPair.buffered].sort((a, b) => a - b)).toEqual([2, 3]);
        expect([...keepPair.dropped].sort((a, b) => a - b)).toEqual([0, 1]);
        expect(keepPair.bufferedTokens).toBe(40);
        expect(keepPair.trimmed).toBe(true);
    });

    it("supports forceTrim immediately even below rawBufferMaxTokens", async () => {
        const covered = coveredMessages([
            makeEventFor("e1", threeCompletedTurns.messages, ["m1", "m2"]),
            makeEventFor("e2", threeCompletedTurns.messages, ["m3", "m4"]),
        ]);
        const window = rawWindow(threeCompletedTurns.entries, { windowTurns: 1, covered });

        const forced = await selectRawBuffer({
            entries: threeCompletedTurns.entries,
            history: threeCompletedTurns.history,
            window,
            previousAnchorId: "m1",
            policy: { enabled: true, rawBufferMaxTokens: 500, rawBufferLowWaterTokens: 40 },
            forceTrim: true,
            tokenizer: charTokenizer,
        });
        expect([...forced.buffered].sort((a, b) => a - b)).toEqual([2, 3]);
        expect([...forced.dropped].sort((a, b) => a - b)).toEqual([0, 1]);
        expect(forced.bufferedTokens).toBe(40);
        expect(forced.trimmed).toBe(true);
    });

    it("handles missing/deleted anchors, anchors already inside the window, and greeting anchors", async () => {
        const greetingSource: MemoryGreetingSource = { fmIndex: -1, hash: greetingSourceHash("Welcome traveler!") };
        const greetingChat: OpenAIChat = { role: "assistant", content: "Welcome traveler!" };
        const history = [greetingChat, ...threeCompletedTurns.history];
        const entries = readEntries(history, threeCompletedTurns.messages, greetingSource);
        const covered = coveredMessages([
            makeEventFor("e0", threeCompletedTurns.messages, ["m1", "m2"], {
                greeting: greetingSource,
            }),
        ]);
        const window = rawWindow(entries, { windowTurns: 1, covered });
        expect(entryAnchorId(entries[0])).toBe(RAW_BUFFER_GREETING_ANCHOR);
        expect([...window.dropped]).toEqual([0, 1, 2]);

        // Greeting anchor keeps covered greeting + m1 + m2 within budget.
        const fromGreeting = await selectRawBuffer({
            entries,
            history,
            window,
            previousAnchorId: RAW_BUFFER_GREETING_ANCHOR,
            policy: { enabled: true, rawBufferMaxTokens: 500, rawBufferLowWaterTokens: 0 },
            tokenizer: charTokenizer,
        });
        expect([...fromGreeting.buffered].sort((a, b) => a - b)).toEqual([0, 1, 2]);
        expect([...fromGreeting.dropped]).toEqual([]);
        expect(fromGreeting.trimmed).toBe(false);

        // Missing/deleted anchor resets cleanly to lowWater without marking trimmed.
        const missingAnchor = await selectRawBuffer({
            entries,
            history,
            window,
            previousAnchorId: "deleted-msg-id",
            policy: { enabled: true, rawBufferMaxTokens: 500, rawBufferLowWaterTokens: 40 },
            tokenizer: charTokenizer,
        });
        expect([...missingAnchor.buffered].sort((a, b) => a - b)).toEqual([1, 2]);
        expect([...missingAnchor.dropped]).toEqual([0]);
        expect(missingAnchor.trimmed).toBe(false);

        // Anchor already at or inside window.start does not resurrect older dropped messages.
        const insideWindow = await selectRawBuffer({
            entries,
            history,
            window,
            previousAnchorId: "m6",
            policy: { enabled: true, rawBufferMaxTokens: 500, rawBufferLowWaterTokens: 40 },
            tokenizer: charTokenizer,
        });
        expect([...insideWindow.buffered]).toEqual([]);
        expect([...insideWindow.dropped].sort((a, b) => a - b)).toEqual([0, 1, 2]);
        expect(insideWindow.trimmed).toBe(false);
    });
});

describe("firstRawAnchorId", () => {
    it("stops at a non-blank dropped gap so an isolated older uncovered or continue-pinned entry cannot resurrect dropped turns", () => {
        const data = makeMessages([
            { id: "m0", role: "user", text: "older uncovered or continue target" },
            { id: "m1", role: "user", text: "dropped covered turn" },
            { id: "m2", role: "char", text: "   " },
            { id: "m3", role: "user", text: "window start" },
            { id: "m4", role: "char", text: "window end" },
        ]);

        // m0, m3, m4 kept; m1 dropped (non-blank) and m2 dropped (blank).
        // Contiguous kept suffix starts at m3, not m0.
        const kept = new Set<OpenAIChat>([data.history[0], data.history[3], data.history[4]]);
        expect(firstRawAnchorId(data.entries, kept, data.history)).toBe("m3");

        // When only blank m2 sits between kept m1 and m3, m0..m1 stay contiguous with the suffix.
        const keptAcrossBlank = new Set<OpenAIChat>([
            data.history[0],
            data.history[1],
            data.history[3],
            data.history[4],
        ]);
        expect(firstRawAnchorId(data.entries, keptAcrossBlank, data.history)).toBe("m0");
    });

    it("returns the greeting anchor sentinel when a non-blank greeting heads the contiguous kept suffix, and skips blank greetings", () => {
        const greetingChat: OpenAIChat = { role: "assistant", content: "Hello!" };
        const data = makeMessages([{ id: "m1", role: "user", text: "Hi" }]);
        const history = [greetingChat, ...data.history];
        const entries = readEntries(history, data.messages, { fmIndex: -1, hash: greetingSourceHash("Hello!") });
        expect(firstRawAnchorId(entries, new Set(history), history)).toBe(RAW_BUFFER_GREETING_ANCHOR);

        // An empty greeting never enters the formatted prompt and must not claim the anchor over m1.
        const blankGreeting: OpenAIChat = { role: "assistant", content: "" };
        const blankHistory = [blankGreeting, ...data.history];
        const blankEntries = readEntries(blankHistory, data.messages, null);
        expect(firstRawAnchorId(blankEntries, new Set(blankHistory), blankHistory)).toBe("m1");
    });
});

describe("yieldBufferedCovered", () => {
    it("yields only buffered covered entries oldest-first before touching uncovered or protected entries", async () => {
        const example: OpenAIChat = { role: "user", content: "example-20-chars....", name: "example_user" };
        const uncovered: OpenAIChat = { role: "user", content: "uncovered-20-chars..", memo: "u0" };
        const buf1: OpenAIChat = { role: "user", content: "buf1-20-chars.......", memo: "b1" };
        const buf2: OpenAIChat = { role: "assistant", content: "buf2-20-chars.......", memo: "b2" };
        const win: OpenAIChat = { role: "user", content: "win-20-chars........", memo: "w1" };
        const raw = [example, uncovered, buf1, buf2, win];
        const bufferedEntries = new Set<OpenAIChat>([buf1, buf2]);

        const result = await yieldBufferedCovered({
            raw,
            bufferedEntries,
            currentTokens: 100,
            maxContextTokens: 85,
            tokenizer: charTokenizer,
            tokenByEntry: new Map([
                [buf1, 20],
                [buf2, 20],
            ]),
        });

        expect(result.yieldedEntries).toEqual([buf1]);
        expect(result.yieldedTokens).toBe(20);
        expect(result.currentTokens).toBe(80);
        expect(result.raw).toEqual([example, uncovered, buf2, win]);
        expect([...bufferedEntries]).toEqual([buf2]);
    });
});

describe("selectMemory raw history buffering", () => {
    const charter: MemoryPage = page("charter", {
        title: "Charter",
        contextMode: "always",
        sections: [section("overview", "Never break the oath.")],
    });

    it("maintains an append-only raw history prefix across turns until crossing rawBufferMaxTokens, then batch-trims once", async () => {
        const allSpec = [
            { id: "m1", role: "user" as const, text: "Turn 1 user message AAAAAAAAAA" }, // 30
            { id: "m2", role: "char" as const, text: "Turn 1 char message BBBBBBBBBB" }, // 30
            { id: "m3", role: "user" as const, text: "Turn 2 user message CCCCCCCCCC" }, // 30
            { id: "m4", role: "char" as const, text: "Turn 2 char message DDDDDDDDDD" }, // 30
            { id: "m5", role: "user" as const, text: "Turn 3 user message EEEEEEEEEE" }, // 30
            { id: "m6", role: "char" as const, text: "Turn 3 char message FFFFFFFFFF" }, // 30
            { id: "m7", role: "user" as const, text: "Turn 4 user message GGGGGGGGGG" }, // 30
            { id: "m8", role: "char" as const, text: "Turn 4 char message HHHHHHHHHH" }, // 30
            { id: "m9", role: "user" as const, text: "Turn 5 user message IIIIIIIIII" }, // 30
        ];
        const policy: Partial<PlacementPolicy> = { rawBufferMaxTokens: 120, rawBufferLowWaterTokens: 0 };

        // Turn 1: m1..m3, none covered yet -> raw history is [m1, m2, m3], anchor = m1.
        const t1Data = makeMessages(allSpec.slice(0, 3));
        const t1 = await selectMemory(makeSelectionInput({ ...t1Data, windowTurns: 1, placement: { policy } }), {
            events: [],
            threads: [],
            pages: [charter],
            facts: [],
            stage: [],
        });
        expect(t1.type).toBe("selected");
        if (t1.type !== "selected") return;
        expect(t1.chats.slice(1).map((c) => c.memo)).toEqual(["m1", "m2", "m3"]);
        expect(t1.bufferedCoveredEntries).toEqual([]);
        expect(t1.placement?.rawBufferAnchorId).toBe("m1");
        expect(t1.placement?.rawBufferTokens).toBe(0);
        expect(t1.placement?.rawBufferTrimCount).toBe(0);
        expect(t1.placement?.rawBufferTrimmed).toBe(false);

        // Turn 2: m1..m5, e1 covers (m1, m2) = 60 <= 120 -> kept raw! Prefix [m1, m2, m3] is append-only.
        const t2Data = makeMessages(allSpec.slice(0, 5));
        const e1 = makeEventFor("e1", t2Data.messages, ["m1", "m2"], { title: "E1", summary: "First event" });
        const t2 = await selectMemory(
            makeSelectionInput({ ...t2Data, windowTurns: 1, placement: { previous: t1.placement, policy } }),
            { events: [e1], threads: [], pages: [charter], facts: [], stage: [] },
        );
        expect(t2.type).toBe("selected");
        if (t2.type !== "selected") return;
        expect(t2.chats.slice(1).map((c) => c.memo)).toEqual(["m1", "m2", "m3", "m4", "m5"]);
        expect(t2.bufferedCoveredEntries.map((c) => c.memo)).toEqual(["m1", "m2"]);
        // protectedEntries stays strictly anchored to windowTurns (m3, m4, m5) — never includes buffered m1/m2!
        expect(t2.protectedEntries.map((c) => c.memo)).toEqual(["m3", "m4", "m5"]);
        expect(t2.placement?.rawBufferAnchorId).toBe("m1");
        expect(t2.placement?.rawBufferTokens).toBe(60);
        expect(t2.placement?.rawBufferTrimmed).toBe(false);
        expect(t2.placement?.rawBufferTrimCount).toBe(0);

        // Turn 3: m1..m7, e1 covers (m1, m2) + e2 covers (m3, m4) = 120 <= 120 -> still append-only!
        const t3Data = makeMessages(allSpec.slice(0, 7));
        const e2 = makeEventFor("e2", t3Data.messages, ["m3", "m4"], { title: "E2", summary: "Second event" });
        const t3 = await selectMemory(
            makeSelectionInput({ ...t3Data, windowTurns: 1, placement: { previous: t2.placement, policy } }),
            { events: [e1, e2], threads: [], pages: [charter], facts: [], stage: [] },
        );
        expect(t3.type).toBe("selected");
        if (t3.type !== "selected") return;
        expect(t3.chats.slice(1).map((c) => c.memo)).toEqual(["m1", "m2", "m3", "m4", "m5", "m6", "m7"]);
        expect(t3.bufferedCoveredEntries.map((c) => c.memo)).toEqual(["m1", "m2", "m3", "m4"]);
        expect(t3.protectedEntries.map((c) => c.memo)).toEqual(["m5", "m6", "m7"]);
        expect(t3.placement?.rawBufferTokens).toBe(120);
        expect(t3.placement?.rawBufferTrimmed).toBe(false);

        // Turn 4: m1..m9, e1+e2+e3 cover (m1..m6) = 180 > 120 -> ONE batch trim down to window.start (m7, m8, m9)!
        const t4Data = makeMessages(allSpec);
        const e3 = makeEventFor("e3", t4Data.messages, ["m5", "m6"], { title: "E3", summary: "Third event" });
        const t4 = await selectMemory(
            makeSelectionInput({ ...t4Data, windowTurns: 1, placement: { previous: t3.placement, policy } }),
            { events: [e1, e2, e3], threads: [], pages: [charter], facts: [], stage: [] },
        );
        expect(t4.type).toBe("selected");
        if (t4.type !== "selected") return;
        expect(t4.chats.slice(1).map((c) => c.memo)).toEqual(["m7", "m8", "m9"]);
        expect(t4.bufferedCoveredEntries).toEqual([]);
        expect(t4.placement?.rawBufferAnchorId).toBe("m7");
        expect(t4.placement?.rawBufferTokens).toBe(0);
        expect(t4.placement?.rawBufferTrimmed).toBe(true);
        expect(t4.placement?.rawBufferTrimCount).toBe(1);
    });

    it("immediately removes retracted, suppressed, and source-edited coverage from bufferedCoveredEntries", async () => {
        const data = makeMessages([
            { id: "m1", role: "user", text: "First turn user text" },
            { id: "m2", role: "char", text: "First turn char text" },
            { id: "m3", role: "user", text: "Second turn user text" },
            { id: "m4", role: "char", text: "Second turn char text" },
            { id: "m5", role: "user", text: "Window user" },
            { id: "m6", role: "char", text: "Window char" },
            { id: "m7", role: "user", text: "Latest user" },
        ]);
        const e1 = makeEventFor("e1", data.messages, ["m1", "m2"], { title: "E1", summary: "First" });
        const e2 = makeEventFor("e2", data.messages, ["m3", "m4"], { title: "E2", summary: "Second" });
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

        // Retract e1 and edit m3 (making e2 stale): none of m1..m4 may remain marked as buffered covered.
        const editedMessages = data.messages.map((msg) =>
            msg.chatId === "m3" ? { ...msg, data: "Edited second turn user text" } : msg,
        );
        const editedHistory = data.history.map((chat) =>
            chat.memo === "m3" ? { ...chat, content: "Edited second turn user text" } : chat,
        );
        const selected = await selectMemory(
            makeSelectionInput({
                messages: editedMessages,
                history: editedHistory,
                windowTurns: 1,
                placement: { previous, policy: { rawBufferMaxTokens: 500 } },
            }),
            {
                events: [{ ...e1, status: "retracted" }, e2],
                threads: [],
                pages: [charter],
                facts: [],
                stage: [],
            },
        );
        expect(selected.type).toBe("selected");
        if (selected.type !== "selected") return;
        expect(selected.bufferedCoveredEntries).toEqual([]);
        expect(selected.placement?.rawBufferTokens).toBe(0);
        // All messages remain raw as uncovered history; neither retracted e1 nor stale e2 appears in items.
        expect(selected.chats.slice(1).map((c) => c.memo)).toEqual(["m1", "m2", "m3", "m4", "m5", "m6", "m7"]);
        expect(selected.items.some((i) => i.id === "e1" || i.id === "e2")).toBe(false);
    });

    it("disables raw buffering when volatileBeforeLastUser is false, policy.enabled is false, or rawBufferMaxTokens is 0", async () => {
        const data = makeMessages([
            { id: "m1", role: "user", text: "Covered user message" },
            { id: "m2", role: "char", text: "Covered char message" },
            { id: "m3", role: "user", text: "Window user" },
            { id: "m4", role: "char", text: "Window char" },
            { id: "m5", role: "user", text: "Latest user" },
        ]);
        const e1 = makeEventFor("e1", data.messages, ["m1", "m2"], { title: "E1", summary: "Covered" });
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

        for (const variant of [
            { volatileBeforeLastUser: false, policy: { enabled: true, rawBufferMaxTokens: 4000 } },
            { volatileBeforeLastUser: true, policy: { enabled: false, rawBufferMaxTokens: 4000 } },
            { volatileBeforeLastUser: true, policy: { enabled: true, rawBufferMaxTokens: 0 } },
        ]) {
            const selected = await selectMemory(
                makeSelectionInput({
                    ...data,
                    windowTurns: 1,
                    volatileBeforeLastUser: variant.volatileBeforeLastUser,
                    placement: { previous, policy: variant.policy },
                }),
                { events: [e1], threads: [], pages: [charter], facts: [], stage: [] },
            );
            expect(selected.type).toBe("selected");
            if (selected.type !== "selected") return;
            expect(selected.chats.slice(1).map((c) => c.memo)).toEqual(["m3", "m4", "m5"]);
            expect(selected.bufferedCoveredEntries).toEqual([]);
        }
    });

    it("never excerpts a message currently buffered in raw history, while still excerpting dropped covered messages", async () => {
        const data = makeMessages([
            { id: "m1", role: "user", text: "ancient obsidian lantern crypt" },
            { id: "m2", role: "char", text: "obsidian lantern glows" },
            { id: "m3", role: "user", text: "silver compass harbor fog" },
            { id: "m4", role: "char", text: "silver compass spins" },
            { id: "m5", role: "user", text: "ok" },
            { id: "m6", role: "char", text: "ok" },
            { id: "m7", role: "user", text: "obsidian lantern silver compass" },
        ]);
        const e1 = makeEventFor("e1", data.messages, ["m1", "m2"], {
            title: "Lantern",
            summary: "Found the obsidian lantern.",
        });
        const e2 = makeEventFor("e2", data.messages, ["m3", "m4"], {
            title: "Compass",
            summary: "Used the silver compass.",
        });
        // Previous anchor is m3 -> (m1, m2) are dropped (effectiveDropped), while (m3, m4) stay buffered raw!
        const previous: PlacementSnapshot = {
            prefixItems: [],
            laneOrders: {},
            prefixTokens: 0,
            prefixFlowCount: 0,
            committedAt: 1,
            compactionCount: 0,
            rebuilt: false,
            rawBufferAnchorId: "m3",
            rawBufferTokens: 0,
            rawBufferTrimCount: 0,
            rawBufferTrimmed: false,
        };

        const selected = await selectMemory(
            makeSelectionInput({
                ...data,
                windowTurns: 1,
                laneTargets: { flow: 0, pages: 0, events: 0, evidence: 600, threads: 0 },
                flowEvents: 0,
                placement: {
                    previous,
                    policy: { rawBufferMaxTokens: 500, rawBufferLowWaterTokens: 0, coalesceMaintenance: false },
                },
            }),
            { events: [e1, e2], threads: [], pages: [charter], facts: [], stage: [] },
        );
        expect(selected.type).toBe("selected");
        if (selected.type !== "selected") return;

        // m3 and m4 are kept raw in bufferedCoveredEntries; m1 and m2 left the prompt.
        expect(selected.bufferedCoveredEntries.map((c) => c.memo)).toEqual(["m3", "m4"]);
        expect(selected.chats.slice(1).map((c) => c.memo)).toEqual(["m3", "m4", "m5", "m6", "m7"]);

        // Evidence excerpts dropped m1/m2, and NEVER duplicates buffered m3/m4!
        const evidenceIds = selected.items.filter((item) => item.lane === "evidence").map((item) => item.id);
        expect(evidenceIds.some((id) => id === "m1" || id === "m2")).toBe(true);
        expect(evidenceIds).not.toContain("m3");
        expect(evidenceIds).not.toContain("m4");
    });

    it("keeps retrieval query and event eligibility strictly anchored to windowTurns regardless of buffered covered turns", async () => {
        const data = makeMessages([
            { id: "m1", role: "user", text: "Do you remember what happened yesterday at the dock?" }, // past cue, covered & buffered!
            { id: "m2", role: "char", text: "The dock was quiet." }, // covered & buffered!
            { id: "m3", role: "user", text: "Let us inspect the door." }, // window
            { id: "m4", role: "char", text: "The hinges creak." }, // window
            { id: "m5", role: "user", text: "Push it open." }, // window, NO past cue
        ]);
        const e1 = makeEventFor("e1", data.messages, ["m1", "m2"], {
            title: "Dock",
            summary: "Visited the dock.",
        });
        const e2 = makeEventFor("e2", data.messages, ["m3", "m4"], {
            title: "Door",
            summary: "Inspected the door.",
        });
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

        // Disable embeddings by returning zero vectors so events lane would ONLY open via past-reading cue in query.
        const h = harness(() => [0, 0]);
        const selected = await selectMemory(
            makeSelectionInput({
                ...data,
                windowTurns: 1,
                laneTargets: { flow: 400, pages: 0, events: 400, evidence: 0, threads: 0 },
                flowEvents: 5,
                flowKeyLineEvents: 0,
                placement: { previous, policy: { rawBufferMaxTokens: 500, coalesceMaintenance: false } },
                embeddings: h.host.embeddings,
            }),
            { events: [e1, e2], threads: [], pages: [charter], facts: [], stage: [] },
        );
        expect(selected.type).toBe("selected");
        if (selected.type !== "selected") return;

        // m1 & m2 are buffered raw, yet the past cue inside m1 MUST NOT leak into the query (events lane stays closed).
        expect(selected.bufferedCoveredEntries.map((c) => c.memo)).toEqual(["m1", "m2"]);
        expect(selected.eventsStatus).toBe("no-match");
        // e1 (whose sources are before window.start, even though buffered) IS eligible for full timeline flow,
        // while e2 (whose sources are inside windowTurns) stays title-only ("recent").
        expect(selected.items.find((i) => i.lane === "flow" && i.id === "e1")?.reason).toBe("timeline");
        expect(selected.items.find((i) => i.lane === "flow" && i.id === "e2")?.reason).toBe("recent");
    });

    it("yields buffered covered entries oldest-first under context pressure before trimming uncovered history, with zero gapTokens", async () => {
        // windowTurns=1 protects [m5, m6, m7]. m1 & m2 are covered & buffered; m3 & m4 are uncovered before window.
        const data = makeMessages([
            { id: "m1", role: "user", text: "A".repeat(40) }, // covered, buffered
            { id: "m2", role: "char", text: "B".repeat(40) }, // covered, buffered
            { id: "m3", role: "user", text: "C".repeat(40) }, // uncovered!
            { id: "m4", role: "char", text: "D".repeat(40) }, // uncovered!
            { id: "m5", role: "user", text: "E".repeat(40) }, // window
            { id: "m6", role: "char", text: "F".repeat(40) }, // window
            { id: "m7", role: "user", text: "G".repeat(40) }, // window
        ]);
        const e1 = makeEventFor("e1", data.messages, ["m1", "m2"], { title: "E1", summary: "Earlier" });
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

        // Measure unconstrained selection with a fixed memoryBudgetTokens (400 << maxContextTokens=2000) so
        // varying extraTokens never shrinks the memory budget!
        const roomy = await selectMemory(
            makeSelectionInput({
                ...data,
                windowTurns: 1,
                memoryBudgetTokens: 400,
                maxContextTokens: 2000,
                extraTokens: 0,
                placement: { previous, policy: { rawBufferMaxTokens: 500, coalesceMaintenance: false } },
            }),
            { events: [e1], threads: [], pages: [charter], facts: [], stage: [] },
        );
        expect(roomy.type).toBe("selected");
        if (roomy.type !== "selected") return;
        expect(roomy.bufferedCoveredEntries.map((c) => c.memo)).toEqual(["m1", "m2"]);

        // Over budget by 35 -> yields ONLY m1 (oldest buffered, 40 tokens), keeps m2 + uncovered m3/m4, gapTokens=0!
        const yieldOne = await selectMemory(
            makeSelectionInput({
                ...data,
                windowTurns: 1,
                memoryBudgetTokens: 400,
                maxContextTokens: 2000,
                extraTokens: 2000 - roomy.currentTokens + 35,
                placement: { previous, policy: { rawBufferMaxTokens: 500, coalesceMaintenance: false } },
            }),
            { events: [e1], threads: [], pages: [charter], facts: [], stage: [] },
        );
        expect(yieldOne.type).toBe("selected");
        if (yieldOne.type !== "selected") return;
        expect(yieldOne.chats.slice(1).map((c) => c.memo)).toEqual(["m2", "m3", "m4", "m5", "m6", "m7"]);
        expect(yieldOne.bufferedCoveredEntries.map((c) => c.memo)).toEqual(["m2"]);
        expect(yieldOne.gapTokens).toBe(0);
        expect(yieldOne.coverage).toBe("covered");
        expect(yieldOne.placement?.rawBufferAnchorId).toBe("m2");
        expect(yieldOne.placement?.rawBufferTokens).toBe(40);

        // Over budget by 80 -> yields m1 and m2, STILL keeps uncovered m3/m4 with gapTokens=0!
        const yieldBoth = await selectMemory(
            makeSelectionInput({
                ...data,
                windowTurns: 1,
                memoryBudgetTokens: 400,
                maxContextTokens: 2000,
                extraTokens: 2000 - roomy.currentTokens + 80,
                placement: { previous, policy: { rawBufferMaxTokens: 500, coalesceMaintenance: false } },
            }),
            { events: [e1], threads: [], pages: [charter], facts: [], stage: [] },
        );
        expect(yieldBoth.type).toBe("selected");
        if (yieldBoth.type !== "selected") return;
        expect(yieldBoth.chats.slice(1).map((c) => c.memo)).toEqual(["m3", "m4", "m5", "m6", "m7"]);
        expect(yieldBoth.bufferedCoveredEntries).toEqual([]);
        expect(yieldBoth.gapTokens).toBe(0);
        expect(yieldBoth.coverage).toBe("covered");
        expect(yieldBoth.placement?.rawBufferAnchorId).toBe("m3");
        expect(yieldBoth.placement?.rawBufferTokens).toBe(0);

        // Over budget by 100 -> yields m1, m2 (0 gap) AND trims uncovered m3 (40 gap, coverage=gap),
        // keeping uncovered m4 and window (m5..m7)!
        const trimUncovered = await selectMemory(
            makeSelectionInput({
                ...data,
                windowTurns: 1,
                memoryBudgetTokens: 400,
                maxContextTokens: 2000,
                extraTokens: 2000 - roomy.currentTokens + 100,
                placement: { previous, policy: { rawBufferMaxTokens: 500, coalesceMaintenance: false } },
            }),
            { events: [e1], threads: [], pages: [charter], facts: [], stage: [] },
        );
        expect(trimUncovered.type).toBe("selected");
        if (trimUncovered.type !== "selected") return;
        expect(trimUncovered.chats.slice(1).map((c) => c.memo)).toEqual(["m4", "m5", "m6", "m7"]);
        expect(trimUncovered.gapTokens).toBe(40);
        expect(trimUncovered.coverage).toBe("gap");
        expect(trimUncovered.placement?.rawBufferAnchorId).toBe("m4");

        // Small-context parity: a send that barely fits WITHOUT raw buffer (m3..m7 only) still succeeds WITH raw buffer!
        const withoutBuffer = await selectMemory(
            makeSelectionInput({
                ...data,
                windowTurns: 1,
                memoryBudgetTokens: 400,
                maxContextTokens: 2000,
                extraTokens: 2000 - (roomy.currentTokens - 80),
                placement: { previous, policy: { rawBufferMaxTokens: 0 } },
            }),
            { events: [e1], threads: [], pages: [charter], facts: [], stage: [] },
        );
        expect(withoutBuffer.type).toBe("selected");
        expect(yieldBoth.type).toBe("selected");
    });

    it("protects an uncovered greeting and an older continueMessageId target while yielding buffered covered entries first", async () => {
        const greetingSource: MemoryGreetingSource = {
            fmIndex: -1,
            hash: greetingSourceHash("Uncovered greeting text!"),
        };
        const greetingChat: OpenAIChat = { role: "assistant", content: "Uncovered greeting text!" };
        // windowTurns=1 protects [m4(u), m5(c), m6(u)]. m1 is pinned by continueMessageId; m2 & m3 are buffered covered.
        const data = makeMessages([
            { id: "m1", role: "char", text: "Continued reply target!!" }, // 24 chars, pinned
            { id: "m2", role: "user", text: "Buffered covered user 1!" }, // 24 chars, covered & buffered
            { id: "m3", role: "char", text: "Buffered covered char 1!" }, // 24 chars, covered & buffered
            { id: "m4", role: "user", text: "Window user text 111111!" },
            { id: "m5", role: "char", text: "Window char reply text!!" },
            { id: "m6", role: "user", text: "Window user latest text!" },
        ]);
        const history = [greetingChat, ...data.history];
        const e1 = makeEventFor("e1", data.messages, ["m1", "m2", "m3"], { title: "E1", summary: "Early exchange" });
        const previous: PlacementSnapshot = {
            prefixItems: [],
            laneOrders: {},
            prefixTokens: 0,
            prefixFlowCount: 0,
            committedAt: 1,
            compactionCount: 0,
            rebuilt: false,
            rawBufferAnchorId: RAW_BUFFER_GREETING_ANCHOR,
            rawBufferTokens: 0,
            rawBufferTrimCount: 0,
            rawBufferTrimmed: false,
        };

        const roomy = await selectMemory(
            makeSelectionInput({
                messages: data.messages,
                history,
                greeting: greetingSource,
                windowTurns: 1,
                continueMessageId: "m1",
                memoryBudgetTokens: 400,
                maxContextTokens: 2000,
                placement: { previous, policy: { rawBufferMaxTokens: 500, coalesceMaintenance: false } },
            }),
            { events: [e1], threads: [], pages: [charter], facts: [], stage: [] },
        );
        expect(roomy.type).toBe("selected");
        if (roomy.type !== "selected") return;
        expect(roomy.bufferedCoveredEntries.map((c) => c.memo)).toEqual(["m2", "m3"]);
        expect(roomy.protectedEntries.map((c) => c.memo)).toContain("m1");

        // Tight budget yields m2 and m3 (48 tokens) while keeping uncovered greeting AND pinned m1 with gapTokens=0!
        const tight = await selectMemory(
            makeSelectionInput({
                messages: data.messages,
                history,
                greeting: greetingSource,
                windowTurns: 1,
                continueMessageId: "m1",
                memoryBudgetTokens: 400,
                maxContextTokens: 2000,
                extraTokens: 2000 - roomy.currentTokens + 48,
                placement: { previous, policy: { rawBufferMaxTokens: 500, coalesceMaintenance: false } },
            }),
            { events: [e1], threads: [], pages: [charter], facts: [], stage: [] },
        );
        expect(tight.type).toBe("selected");
        if (tight.type !== "selected") return;
        expect(tight.chats.slice(1)).toContain(greetingChat);
        expect(tight.chats.slice(1).map((c) => c.memo)).toEqual([undefined, "m1", "m4", "m5", "m6"]);
        expect(tight.gapTokens).toBe(0);
        expect(tight.coverage).toBe("covered");
        // Contiguous kept suffix stops at dropped m2/m3 gap -> anchor is m4 (not greeting or m1!).
        expect(tight.placement?.rawBufferAnchorId).toBe("m4");
    });

    it("supports Pass 2 evidence rebuild after yielding buffered entries and rolls back buffered state if Pass 2 does not fit", async () => {
        // windowTurns=1 protects [m4(u), m5(c), m6(u)]. m1 & m2 are covered & buffered; m3 is uncovered.
        const data = makeMessages([
            {
                id: "m1",
                role: "user",
                text: "sapphire astrolabe vaulted clocktower chamber",
            }, // 45 chars, covered & buffered
            {
                id: "m2",
                role: "char",
                text: "D".repeat(90),
            }, // 90 chars, covered & buffered
            {
                id: "m3",
                role: "user",
                text: "Uncovered note about staircase",
            }, // 30 chars, uncovered
            { id: "m4", role: "user", text: "ok" },
            { id: "m5", role: "char", text: "ok" },
            { id: "m6", role: "user", text: "sapphire astrolabe vaulted clocktower" },
        ]);
        const e1 = makeEventFor("e1", data.messages, ["m1", "m2"], {
            title: "Clocktower",
            summary: "Visited the tower.",
        });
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

        const roomy = await selectMemory(
            makeSelectionInput({
                ...data,
                windowTurns: 1,
                memoryBudgetTokens: 600,
                laneTargets: { flow: 0, pages: 0, events: 0, evidence: 400, threads: 0 },
                flowEvents: 0,
                maxContextTokens: 2000,
                placement: { previous, policy: { rawBufferMaxTokens: 500, coalesceMaintenance: false } },
            }),
            { events: [e1], threads: [], pages: [charter], facts: [], stage: [] },
        );
        expect(roomy.type).toBe("selected");
        if (roomy.type !== "selected") return;
        expect(roomy.items.filter((i) => i.lane === "evidence")).toEqual([]);

        // Over budget by 10 -> Pass 1 yields m1 (-45, headroom 35). Pass 2 rebuilds evidence with m1's excerpt
        // (~85 tokens -> +50 over), so Pass 2 yields m2 (-90) BEFORE uncovered m3 and fits with gapTokens=0!
        const pass2YieldsM2 = await selectMemory(
            makeSelectionInput({
                ...data,
                windowTurns: 1,
                memoryBudgetTokens: 600,
                laneTargets: { flow: 0, pages: 0, events: 0, evidence: 400, threads: 0 },
                flowEvents: 0,
                maxContextTokens: 2000,
                extraTokens: 2000 - roomy.currentTokens + 10,
                placement: { previous, policy: { rawBufferMaxTokens: 500, coalesceMaintenance: false } },
            }),
            { events: [e1], threads: [], pages: [charter], facts: [], stage: [] },
        );
        expect(pass2YieldsM2.type).toBe("selected");
        if (pass2YieldsM2.type !== "selected") return;
        expect(pass2YieldsM2.items.filter((i) => i.lane === "evidence").map((i) => i.id)).toEqual(["m1"]);
        expect(pass2YieldsM2.chats.slice(1).map((c) => c.memo)).toEqual(["m3", "m4", "m5", "m6"]);
        expect(pass2YieldsM2.bufferedCoveredEntries).toEqual([]);
        expect(pass2YieldsM2.gapTokens).toBe(0);
        expect(pass2YieldsM2.coverage).toBe("covered");
        expect(pass2YieldsM2.placement?.rawBufferTokens).toBe(0);

        // Pass 2 discard rollback: with NO uncovered m3 and tiny m2 (5 chars), Pass 1 yields m1 (-45) and fits,
        // while Pass 2 adds m1's excerpt (~85 tokens) which cannot fit even after yielding m2 (-5)!
        // Pass 2 must be discarded so Pass 1 stands with m2 still buffered and rawBufferTokens === 5!
        const tightData = makeMessages([
            { id: "m1", role: "user", text: "sapphire astrolabe vaulted clocktower chamber" }, // 45 chars
            { id: "m2", role: "char", text: "Short" }, // 5 chars, buffered
            { id: "m4", role: "user", text: "ok" },
            { id: "m5", role: "char", text: "ok" },
            { id: "m6", role: "user", text: "sapphire astrolabe vaulted clocktower" },
        ]);
        const tightEvent = makeEventFor("e1", tightData.messages, ["m1", "m2"], {
            title: "Clocktower",
            summary: "Visited the tower.",
        });
        const tightRoomy = await selectMemory(
            makeSelectionInput({
                ...tightData,
                windowTurns: 1,
                memoryBudgetTokens: 600,
                laneTargets: { flow: 0, pages: 0, events: 0, evidence: 400, threads: 0 },
                flowEvents: 0,
                maxContextTokens: 2000,
                placement: { previous, policy: { rawBufferMaxTokens: 500, coalesceMaintenance: false } },
            }),
            { events: [tightEvent], threads: [], pages: [charter], facts: [], stage: [] },
        );
        expect(tightRoomy.type).toBe("selected");
        if (tightRoomy.type !== "selected") return;

        // Over budget by 40 -> Pass 1 yields m1 (-45, headroom 5), keeps m2 (5 chars).
        // Pass 2 adds ~85-token excerpt (+80 over), yields m2 (-5, still +75 over) -> discarded!
        const rollback = await selectMemory(
            makeSelectionInput({
                ...tightData,
                windowTurns: 1,
                memoryBudgetTokens: 600,
                laneTargets: { flow: 0, pages: 0, events: 0, evidence: 400, threads: 0 },
                flowEvents: 0,
                maxContextTokens: 2000,
                extraTokens: 2000 - tightRoomy.currentTokens + 40,
                placement: { previous, policy: { rawBufferMaxTokens: 500, coalesceMaintenance: false } },
            }),
            { events: [tightEvent], threads: [], pages: [charter], facts: [], stage: [] },
        );
        expect(rollback.type).toBe("selected");
        if (rollback.type !== "selected") return;
        expect(rollback.items.filter((i) => i.lane === "evidence")).toEqual([]);
        expect(rollback.chats.slice(1).map((c) => c.memo)).toEqual(["m2", "m4", "m5", "m6"]);
        expect(rollback.bufferedCoveredEntries.map((c) => c.memo)).toEqual(["m2"]);
        expect(rollback.placement?.rawBufferTokens).toBe(5);
        expect(rollback.placement?.rawBufferAnchorId).toBe("m2");
        expect(rollback.gapTokens).toBe(0);
    });
});
