// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Message } from "../../../../../shared/database.ts";
import { createHypaV3Preset } from "../../../../../shared/hypaV3Presets.ts";
import type { OpenAIChat } from "../../../../../shared/openai.ts";
import type { MemoryEvent, MemoryStoryDate } from "../../../../../shared/structuredMemory.ts";
import { messageSourceHash } from "../../../data/memoryStore.ts";
import { assemblePrompt } from "../../assemble.ts";
import { contextAssembly, selectOnlyJob } from "../../../tests/assembleHarness.ts";
import type { MemoryTokenizer } from "../host.ts";
import {
    buildMemoryCard,
    eventLine,
    flowEventLine,
    flowLine,
    pageLine,
    preflightMemoryCard,
    stripCardItemTags,
    type PageLineParts,
} from "./card.ts";
import type { Lane, LaneCandidate } from "./lanes.ts";
import { prepareRetrieval, retrieveLanes } from "./retrieve.ts";
import { readEntries, selectMemory, type MemorySelectionInput } from "./step.ts";
import { entry, event, harness, input, items, page, section, settings } from "./tests/retrieveHarness.ts";

const RULE_HEADER =
    "These records are authoritative for the past, and the scene for the present; recent messages win over both.";

const characters: MemoryTokenizer = { tokenizeChat: async ({ content }) => content.length };

const candidate = (lane: LaneCandidate["lane"], id: string, line: string, order = 0): LaneCandidate => ({
    lane,
    id,
    line,
    order,
    kind:
        lane === "required" || lane === "pages"
            ? "page"
            : lane === "threads"
              ? "thread"
              : lane === "evidence"
                ? "evidence"
                : "event",
    reason: "selected",
    score: 1,
});

async function spentCard(...args: Parameters<typeof buildMemoryCard>) {
    const card = await buildMemoryCard(...args);
    if (card.type !== "card") throw new Error(`Expected card, got ${card.type}`);
    return card;
}

function makeMessages(turns: number, trailingUser?: string): Message[] {
    const messages: Message[] = [];
    for (let turn = 1; turn <= turns; turn++) {
        messages.push(
            { chatId: `u${turn}`, role: "user", data: `User turn ${turn}` },
            { chatId: `c${turn}`, role: "char", data: `Reply turn ${turn}` },
        );
    }
    if (trailingUser !== undefined) {
        messages.push({ chatId: `u${turns + 1}`, role: "user", data: trailingUser });
    }
    return messages;
}

function toEntries(messages: readonly Message[], greeting?: { fmIndex: number; hash: string }) {
    const chats: OpenAIChat[] = messages.map(({ chatId, role, data }) => ({
        role: role === "char" ? "assistant" : "user",
        content: data,
        memo: chatId,
    }));
    if (greeting) {
        chats.unshift({ role: "assistant", content: "Opening scene greeting." });
    }
    return { chats, entries: readEntries(chats, messages, greeting ?? null) };
}

function selectionInput(
    host: MemorySelectionInput["host"],
    messages: Message[],
    options: {
        volatileBeforeLastUser?: boolean;
        flowEvents?: number;
        flowKeyLineEvents?: number;
        laneTargets?: { flow: number; pages: number; events: number; evidence: number; threads: number };
        memoryBudgetTokens?: number;
        maxContextTokens?: number;
        windowTurns?: number;
        tokenizer?: MemoryTokenizer;
    } = {},
): MemorySelectionInput {
    const { chats, entries } = toEntries(messages);
    const tokenizer = options.tokenizer ?? characters;
    return {
        host: { ...host, db: { ...host.db, maxResponse: 0 } },
        settings: createHypaV3Preset("Determinism", {
            budgetMode: "tokens",
            memoryBudgetTokens: options.memoryBudgetTokens ?? 10000,
            structured: settings({
                windowTurns: options.windowTurns ?? 1,
                flowEvents: options.flowEvents ?? 2,
                flowKeyLineEvents: options.flowKeyLineEvents ?? 1,
                volatileBeforeLastUser: options.volatileBeforeLastUser ?? true,
                laneTargets: options.laneTargets ?? { flow: 1500, pages: 0, events: 1500, evidence: 0, threads: 0 },
            }),
        }).settings,
        tokenizer,
        chats,
        historyStart: 0,
        entries,
        messages,
        currentTokens: chats.reduce((sum, { content }) => sum + content.length, 0),
        maxContextTokens: options.maxContextTokens ?? 100000,
        continueMessageId: undefined,
        tooMuchToken: "TOO_MUCH_TOKEN",
    };
}

describe("stable turn numbers across history mutations", () => {
    it("keeps later events' Turn N prefixes unchanged when an earlier event is retracted or suppressed", async () => {
        const h = harness();
        const messages = makeMessages(4, "Remember what happened earlier?");
        const { entries } = toEntries(messages);
        const buildEvents = (firstOverride: Partial<MemoryEvent> = {}) => [
            event("ev1", ["u1", "c1"], {
                title: "First",
                summary: "First summary",
                storyTime: { text: "Morning", date: { year: 2025, month: 4, day: 1 } },
                ...firstOverride,
            }),
            event("ev2", ["u2", "c2"], {
                title: "Second",
                summary: "Second summary",
                storyTime: { text: "Noon", date: { year: 2025, month: 4, day: 2 } },
            }),
            event("ev3", ["u3", "c3"], {
                title: "Third",
                summary: "Third summary",
                storyTime: { text: "Dusk", date: { year: 2025, month: 4, day: 3 } },
            }),
        ];
        const run = (events: MemoryEvent[]) =>
            retrieveLanes(
                h.host,
                input({
                    entries,
                    events,
                    window: { start: 6, dropped: new Set([0, 1, 2, 3, 4, 5]) },
                    settings: settings({
                        flowEvents: 3,
                        flowKeyLineEvents: 0,
                        laneTargets: { flow: 1500, pages: 0, events: 1500, evidence: 0, threads: 0 },
                    }),
                }),
            );

        const baseline = await run(buildEvents());
        const retracted = await run(buildEvents({ status: "retracted" }));
        const suppressed = await run(buildEvents({ suppressed: true }));

        const linesById = (result: Awaited<ReturnType<typeof run>>) => ({
            flowTitles: Object.fromEntries(items(result, "flow").map(({ id, line }) => [id, line])),
            flowFull: Object.fromEntries(
                result.lanes.find(({ lane }) => lane === "flow")!.flow!.full.map(({ id, line }) => [id, line]),
            ),
            events: Object.fromEntries(items(result, "events").map(({ id, line }) => [id, line])),
        });

        const base = linesById(baseline);
        expect(base.flowTitles.ev2).toBe("[m:flow:ev2] Turn 2: (2025-04-02) Second");
        expect(base.flowTitles.ev3).toBe("[m:flow:ev3] Turn 3: (2025-04-03) Third");
        expect(base.events.ev2).toBe("[m:ev2] Turn 2: (2025-04-02, Noon) Second: Second summary");
        expect(base.events.ev3).toBe("[m:ev3] Turn 3: (2025-04-03, Dusk) Third: Third summary");

        for (const mutated of [retracted, suppressed]) {
            const actual = linesById(mutated);
            expect(actual.flowTitles.ev1).toBeUndefined();
            expect(actual.flowFull.ev1).toBeUndefined();
            expect(actual.events.ev1).toBeUndefined();
            expect(actual.flowTitles.ev2).toBe(base.flowTitles.ev2);
            expect(actual.flowTitles.ev3).toBe(base.flowTitles.ev3);
            expect(actual.flowFull.ev2).toBe(base.flowFull.ev2);
            expect(actual.flowFull.ev3).toBe(base.flowFull.ev3);
            expect(actual.events.ev2).toBe(base.events.ev2);
            expect(actual.events.ev3).toBe(base.events.ev3);
        }
    });

    it("leaves earlier event lines byte-for-byte identical when appending a new turn, updating only the trailing anchor", async () => {
        const h = harness();
        const messagesTurn3 = makeMessages(3, "Remember the bridge?");
        const messagesTurn4 = [
            ...makeMessages(3),
            { chatId: "u4", role: "user" as const, data: "We reached the tower." },
            { chatId: "c4", role: "char" as const, data: "The lantern glowed." },
            { chatId: "u5", role: "user" as const, data: "Remember the bridge?" },
        ];
        const earlierEvent = event("bridge", ["u1", "c1"], {
            title: "Bridge crossing",
            summary: "Crossed the stone bridge.",
            storyTime: { text: "3월 31일 저녁", date: { year: 2025, month: 3, day: 31 } },
            keyLines: [{ speaker: "Ada", text: "Hold the rope." }],
            sources: [
                { messageId: "u1", index: 0, hash: messageSourceHash(messagesTurn3[0]) },
                { messageId: "c1", index: 1, hash: messageSourceHash(messagesTurn3[1]) },
            ],
        });
        const laterEvent = event("tower", ["u4", "c4"], {
            title: "Tower arrival",
            summary: "Reached the tower.",
            storyTime: { text: "April 5", date: { year: 2025, month: 4, day: 5 } },
            sources: [
                { messageId: "u4", index: 6, hash: messageSourceHash(messagesTurn4[6]) },
                { messageId: "c4", index: 7, hash: messageSourceHash(messagesTurn4[7]) },
            ],
        });

        const first = await selectMemory(
            selectionInput(h.host, messagesTurn3, {
                volatileBeforeLastUser: false,
                flowEvents: 2,
                flowKeyLineEvents: 2,
                laneTargets: { flow: 1500, pages: 0, events: 1500, evidence: 0, threads: 0 },
            }),
            { events: [earlierEvent], pages: [], threads: [], stage: [] },
        );
        const second = await selectMemory(
            selectionInput(h.host, messagesTurn4, {
                volatileBeforeLastUser: false,
                flowEvents: 2,
                flowKeyLineEvents: 2,
                laneTargets: { flow: 1500, pages: 0, events: 1500, evidence: 0, threads: 0 },
            }),
            { events: [earlierEvent, laterEvent], pages: [], threads: [], stage: [] },
        );

        expect(first.type).toBe("selected");
        expect(second.type).toBe("selected");
        if (first.type !== "selected" || second.type !== "selected") throw new Error("Expected selected");

        const firstCard = first.chats.find(({ memo }) => memo === "supaMemory")!.content;
        const secondCard = second.chats.find(({ memo }) => memo === "supaMemory")!.content;

        const bridgeLineFirst = firstCard.split("\n").find((line) => line.startsWith("[m:flow:bridge] "));
        const bridgeLineSecond = secondCard.split("\n").find((line) => line.startsWith("[m:flow:bridge] "));
        expect(bridgeLineFirst).toBe(
            '[m:flow:bridge] Turn 1: (2025-03-31, 3월 31일 저녁) Bridge crossing: Crossed the stone bridge. "Hold the rope." (Ada)',
        );
        expect(bridgeLineSecond).toBe(bridgeLineFirst);

        // Verify flow titles and events lane lines are also byte-identical across turns.
        const retr1 = await retrieveLanes(
            h.host,
            input({
                entries: toEntries(messagesTurn3).entries,
                events: [earlierEvent],
                window: { start: 4, dropped: new Set([0, 1, 2, 3]) },
                settings: settings({
                    flowEvents: 2,
                    flowKeyLineEvents: 2,
                    laneTargets: { flow: 1500, pages: 0, events: 1500, evidence: 0, threads: 0 },
                }),
            }),
        );
        const retr2 = await retrieveLanes(
            h.host,
            input({
                entries: toEntries(messagesTurn4).entries,
                events: [earlierEvent, laterEvent],
                window: { start: 8, dropped: new Set([0, 1, 2, 3, 4, 5, 6, 7]) },
                settings: settings({
                    flowEvents: 2,
                    flowKeyLineEvents: 2,
                    laneTargets: { flow: 1500, pages: 0, events: 1500, evidence: 0, threads: 0 },
                }),
            }),
        );
        expect(items(retr2, "flow").find(({ id }) => id === "bridge")?.line).toBe(
            items(retr1, "flow").find(({ id }) => id === "bridge")?.line,
        );
        expect(items(retr2, "events").find(({ id }) => id === "bridge")?.line).toBe(
            items(retr1, "events").find(({ id }) => id === "bridge")?.line,
        );
        expect(firstCard.endsWith("Current point: Turn 4; story date 2025-03-31.")).toBe(true);
        expect(secondCard.endsWith("Current point: Turn 5; story date 2025-04-05.")).toBe(true);
    });

    it("computes Turn 0 for greetings, ignores blank replies, and distinguishes trailing user vs continue sends", async () => {
        const greeting = { fmIndex: -1, hash: "open" };
        const greetingEntry = { messageId: undefined, role: "char" as const, greeting, text: "Welcome." };

        // Empty history
        expect(
            (await prepareRetrieval(input({ entries: [], events: [], window: { start: 0, dropped: new Set() } })))
                .currentTurn,
        ).toBe(0);

        // Greeting only
        const greetingOnly = await prepareRetrieval(
            input({
                entries: [greetingEntry],
                events: [event("open", [], { greeting })],
                window: { start: 0, dropped: new Set() },
            }),
        );
        expect(greetingOnly.currentTurn).toBe(0);
        expect(greetingOnly.placed[0].turn).toBe(0);

        // Greeting + user awaiting first reply -> Turn 1
        const greetingPlusUser = await prepareRetrieval(
            input({
                entries: [greetingEntry, entry("u1", "Hello", "user")],
                events: [event("open", [], { greeting })],
                window: { start: 1, dropped: new Set([0]) },
            }),
        );
        expect(greetingPlusUser.currentTurn).toBe(1);
        expect(greetingPlusUser.placed[0].turn).toBe(0);

        // Blank assistant replies and blank trailing messages never increment turn counts
        const withBlanks = await prepareRetrieval(
            input({
                entries: [
                    greetingEntry,
                    entry("u1", "Step 1", "user"),
                    entry("c1", "Reply 1", "char"),
                    entry("blank-mid", "  \n\t  ", "char"),
                    entry("u2", "Step 2", "user"),
                    entry("c2", "Reply 2", "char"),
                    entry("blank-end-user", "   ", "user"),
                ],
                events: [event("ev0", [], { greeting }), event("ev1", ["u1", "c1"]), event("ev2", ["u2", "c2"])],
                window: { start: 4, dropped: new Set([0, 1, 2, 3]) },
            }),
        );
        expect(withBlanks.placed.map(({ event: ev, turn }) => [ev.id, turn])).toEqual([
            ["ev0", 0],
            ["ev1", 1],
            ["ev2", 2],
        ]);
        // Trailing non-blank is char ("c2") -> continue stays at Turn 2
        expect(withBlanks.currentTurn).toBe(2);

        // Trailing non-blank user + trailing blank char -> Turn 3
        const trailingUserWithBlankChar = await prepareRetrieval(
            input({
                entries: [
                    greetingEntry,
                    entry("u1", "Step 1", "user"),
                    entry("c1", "Reply 1", "char"),
                    entry("u2", "Step 2", "user"),
                    entry("c2", "Reply 2", "char"),
                    entry("u3", "Step 3", "user"),
                    entry("blank-char", "\n", "char"),
                ],
                events: [],
                window: { start: 5, dropped: new Set() },
            }),
        );
        expect(trailingUserWithBlankChar.currentTurn).toBe(3);

        // Consecutive user messages still count +1 above completed turns
        const doubleUser = await prepareRetrieval(
            input({
                entries: [
                    entry("u1", "A", "user"),
                    entry("c1", "B", "char"),
                    entry("u2", "C", "user"),
                    entry("u3", "D", "user"),
                ],
                events: [],
                window: { start: 2, dropped: new Set() },
            }),
        );
        expect(doubleUser.currentTurn).toBe(2);
    });

    it("keeps unrelated events' Turn N unchanged when a message is edited and excludes the stale edited event", async () => {
        const h = harness();
        const messages = makeMessages(4, "Remember everything?");
        const events = [
            event("ev1", [], {
                title: "Turn one",
                summary: "First event",
                sources: [{ messageId: "c1", index: 1, hash: messageSourceHash(messages[1]) }],
            }),
            event("ev2", [], {
                title: "Turn two",
                summary: "Edited secret text",
                sources: [{ messageId: "c2", index: 3, hash: messageSourceHash(messages[3]) }],
            }),
            event("ev3", [], {
                title: "Turn three",
                summary: "Third event",
                sources: [{ messageId: "c3", index: 5, hash: messageSourceHash(messages[5]) }],
            }),
        ];

        const editedMessages = messages.map((msg) =>
            msg.chatId === "c2" ? { ...msg, data: "Completely rewritten reply 2" } : msg,
        );
        const before = await selectMemory(
            selectionInput(h.host, messages, {
                volatileBeforeLastUser: false,
                flowEvents: 4,
                laneTargets: { flow: 1500, pages: 0, events: 1500, evidence: 0, threads: 0 },
            }),
            { events, pages: [], threads: [], stage: [] },
        );
        const after = await selectMemory(
            selectionInput(h.host, editedMessages, {
                volatileBeforeLastUser: false,
                flowEvents: 4,
                laneTargets: { flow: 1500, pages: 0, events: 1500, evidence: 0, threads: 0 },
            }),
            { events, pages: [], threads: [], stage: [] },
        );

        expect(before.type).toBe("selected");
        expect(after.type).toBe("selected");
        if (before.type !== "selected" || after.type !== "selected") throw new Error("Expected selected");

        const beforeText = before.chats.find(({ memo }) => memo === "supaMemory")!.content;
        const afterText = after.chats.find(({ memo }) => memo === "supaMemory")!.content;
        expect(afterText).not.toContain("Edited secret text");
        expect(after.excluded).toContainEqual(expect.objectContaining({ id: "ev2", reason: "stale" }));

        for (const tag of ["[m:flow:ev1] ", "[m:flow:ev3] "]) {
            expect(afterText.split("\n").find((line) => line.startsWith(tag))).toBe(
                beforeText.split("\n").find((line) => line.startsWith(tag)),
            );
        }
        expect(afterText).toContain("[m:flow:ev3] Turn 3:");
    });

    it("produces identical Turn 1..K prefixes on a branch diverged at turn K and its parent chat", async () => {
        const h = harness();
        const sharedMessages = makeMessages(3);
        const parentMessages: Message[] = [
            ...sharedMessages,
            { chatId: "u4-parent", role: "user", data: "Take the north road." },
            { chatId: "c4-parent", role: "char", data: "We went north." },
            { chatId: "u5-parent", role: "user", data: "Remember turns 1-3?" },
        ];
        const branchMessages: Message[] = [
            ...sharedMessages,
            { chatId: "u4-branch", role: "user", data: "Take the south road." },
        ];
        const sharedEvents = [1, 2, 3].map((turn) =>
            event(`ev${turn}`, [`u${turn}`, `c${turn}`], {
                title: `Milestone ${turn}`,
                summary: `Summary ${turn}`,
                storyTime: { text: `Day ${turn}`, date: { year: 2025, month: 4, day: turn } },
            }),
        );
        const parentExtra = event("ev4-parent", ["u4-parent", "c4-parent"], {
            title: "North road",
            summary: "Took north road",
            storyTime: { text: "Day 4", date: { year: 2025, month: 4, day: 4 } },
        });

        const parentResult = await retrieveLanes(
            h.host,
            input({
                entries: toEntries(parentMessages).entries,
                events: [...sharedEvents, parentExtra],
                window: { start: 8, dropped: new Set([0, 1, 2, 3, 4, 5, 6, 7]) },
                settings: settings({
                    flowEvents: 4,
                    flowKeyLineEvents: 0,
                    laneTargets: { flow: 1500, pages: 0, events: 1500, evidence: 0, threads: 0 },
                }),
            }),
        );
        const branchResult = await retrieveLanes(
            h.host,
            input({
                entries: toEntries(branchMessages).entries,
                events: sharedEvents,
                window: { start: 6, dropped: new Set([0, 1, 2, 3, 4, 5]) },
                settings: settings({
                    flowEvents: 4,
                    flowKeyLineEvents: 0,
                    laneTargets: { flow: 1500, pages: 0, events: 1500, evidence: 0, threads: 0 },
                }),
            }),
        );

        for (const id of ["ev1", "ev2", "ev3"]) {
            expect(items(branchResult, "flow").find((item) => item.id === id)?.line).toBe(
                items(parentResult, "flow").find((item) => item.id === id)?.line,
            );
            expect(
                branchResult.lanes.find(({ lane }) => lane === "flow")!.flow!.full.find((item) => item.id === id)?.line,
            ).toBe(
                parentResult.lanes.find(({ lane }) => lane === "flow")!.flow!.full.find((item) => item.id === id)?.line,
            );
            expect(items(branchResult, "events").find((item) => item.id === id)?.line).toBe(
                items(parentResult, "events").find((item) => item.id === id)?.line,
            );
        }
        expect(branchResult.currentTurn).toBe(4);
        expect(parentResult.currentTurn).toBe(5);
    });
});

describe("absolute dates, chronological ordering, and storyTime deduplication", () => {
    it("deduplicates date and storyTime.text for exact, prefix, distinct, and undated cases", () => {
        const cases = [
            {
                label: "2025-03-31",
                text: "2025-03-31",
                expectedBody: "(2025-03-31) Title: Summary",
                expectedTitle: "(2025-03-31) Title",
            },
            {
                label: "2025-03-31",
                text: "2025-03-31 evening",
                expectedBody: "(2025-03-31 evening) Title: Summary",
                expectedTitle: "(2025-03-31) Title",
            },
            {
                label: "2025-03-31",
                text: "2025-03-31, evening",
                expectedBody: "(2025-03-31, evening) Title: Summary",
                expectedTitle: "(2025-03-31) Title",
            },
            {
                label: "04-03",
                text: "04-03 dusk",
                expectedBody: "(04-03 dusk) Title: Summary",
                expectedTitle: "(04-03) Title",
            },
            {
                label: "2025-03-31",
                text: "3월 31일 저녁",
                expectedBody: "(2025-03-31, 3월 31일 저녁) Title: Summary",
                expectedTitle: "(2025-03-31) Title",
            },
            {
                label: "2025-03-31",
                text: "",
                expectedBody: "(2025-03-31) Title: Summary",
                expectedTitle: "(2025-03-31) Title",
            },
            {
                label: undefined,
                text: "Dawn",
                expectedBody: "(Dawn) Title: Summary",
                expectedTitle: "Title",
            },
            {
                label: undefined,
                text: "",
                expectedBody: "Title: Summary",
                expectedTitle: "Title",
            },
        ];

        for (const { label, text, expectedBody, expectedTitle } of cases) {
            const ev = { id: "ev", title: "Title", summary: "Summary", storyTime: { text }, keyLines: [] };
            expect(eventLine(ev, label, 7)).toBe(`[m:ev] Turn 7: ${expectedBody}`);
            expect(flowEventLine(ev, 7, label)).toBe(`[m:flow:ev] Turn 7: ${expectedBody}`);
            expect(flowLine(ev, 7, label)).toBe(`[m:flow:ev] Turn 7: ${expectedTitle}`);
        }
    });

    it("keeps older events' absolute date lines immutable when the newest story date advances or includes future dates", async () => {
        const h = harness();
        const entries = [entry("c1"), entry("c2"), entry("c3"), entry("q", "Remember everything?", "user")];
        const early = event("early", ["c1"], {
            title: "Start",
            summary: "Started journey",
            storyTime: { text: "Morning", date: { year: 2025, month: 4, day: 1 } },
        });
        const future = event("future", ["c2"], {
            title: "Prophecy",
            summary: "Saw a future date",
            storyTime: { text: "Next month", date: { year: 2025, month: 5, day: 10 } },
        });
        const newestA = event("newest", ["c3"], {
            title: "Camp",
            summary: "Made camp",
            storyTime: { text: "Night", date: { year: 2025, month: 4, day: 2 } },
        });
        const newestB = event("newest", ["c3"], {
            title: "Camp",
            summary: "Made camp",
            storyTime: { text: "Night", date: { year: 2025, month: 4, day: 20 } },
        });

        const opts = (events: MemoryEvent[]) =>
            input({
                entries,
                events,
                window: { start: 3, dropped: new Set([0, 1, 2]) },
                settings: settings({
                    flowEvents: 3,
                    flowKeyLineEvents: 0,
                    laneTargets: { flow: 1500, pages: 0, events: 1500, evidence: 0, threads: 0 },
                }),
            });

        const runA = await retrieveLanes(h.host, opts([early, future, newestA]));
        const runB = await retrieveLanes(h.host, opts([early, future, newestB]));

        expect(runA.storyDate).toEqual({ year: 2025, month: 4, day: 2 });
        expect(runB.storyDate).toEqual({ year: 2025, month: 4, day: 20 });

        for (const id of ["early", "future"]) {
            expect(items(runB, "flow").find((item) => item.id === id)?.line).toBe(
                items(runA, "flow").find((item) => item.id === id)?.line,
            );
            expect(items(runB, "events").find((item) => item.id === id)?.line).toBe(
                items(runA, "events").find((item) => item.id === id)?.line,
            );
        }
        expect(items(runA, "events").find(({ id }) => id === "future")?.line).toBe(
            "[m:future] Turn 2: (2025-05-10, Next month) Prophecy: Saw a future date",
        );
    });

    it("renders undated events in chronological Turn N order", async () => {
        const h = harness();
        const entries = [entry("c1"), entry("c2"), entry("c3"), entry("q", "Remember?", "user")];
        const events = [
            event("third", ["c3"], { title: "Third", summary: "Three", storyTime: { text: "" } }),
            event("first", ["c1"], { title: "First", summary: "One", storyTime: { text: "" } }),
            event("second", ["c2"], { title: "Second", summary: "Two", storyTime: { text: "" } }),
        ];
        const retrieved = await retrieveLanes(
            h.host,
            input({
                entries,
                events,
                window: { start: 3, dropped: new Set([0, 1, 2]) },
                settings: settings({
                    flowEvents: 0,
                    flowKeyLineEvents: 0,
                    laneTargets: { flow: 1500, pages: 0, events: 1500, evidence: 0, threads: 0 },
                }),
            }),
        );
        const card = await spentCard(characters, {
            maximum: 10000,
            lanes: retrieved.lanes,
            currentTurn: retrieved.currentTurn,
        });
        expect(card.stable.split("\n").filter((line) => line.startsWith("[m:flow:"))).toEqual([
            "[m:flow:first] Turn 1: First: One",
            "[m:flow:second] Turn 2: Second: Two",
            "[m:flow:third] Turn 3: Third: Three",
        ]);
    });

    it("orders same-day and same-place events deterministically by Turn, createdRevision, then id in rendered cards", async () => {
        const h = harness();
        const entries = [entry("c1"), entry("c2"), entry("q", "Remember today?", "user")];
        const sameDay = { year: 2025, month: 4, day: 1 };
        const baseEvents = [
            // Same place (Turn 1): z-first has lower createdRevision than a-second, so z-first is older.
            event("z-first", ["c1"], {
                createdRevision: 1,
                title: "Breakfast",
                summary: "Ate bread",
                storyTime: { text: "Morning", date: sameDay },
            }),
            event("a-second", ["c1"], {
                createdRevision: 2,
                title: "Lunch",
                summary: "Ate soup",
                storyTime: { text: "Noon", date: sameDay },
            }),
            // Same place (Turn 2) and equal createdRevision: tie broken deterministically by id.
            event("b-dusk", ["c2"], {
                createdRevision: 3,
                title: "Dusk",
                summary: "Lit lamps",
                storyTime: { text: "Dusk", date: sameDay },
            }),
            event("a-afternoon", ["c2"], {
                createdRevision: 3,
                title: "Afternoon",
                summary: "Walked market",
                storyTime: { text: "Afternoon", date: sameDay },
            }),
        ];

        const renderFlowOrder = async (ordered: MemoryEvent[]) => {
            const retrieved = await retrieveLanes(
                h.host,
                input({
                    entries,
                    events: ordered,
                    window: { start: 2, dropped: new Set([0, 1]) },
                    settings: settings({
                        flowEvents: 0,
                        flowKeyLineEvents: 0,
                        laneTargets: { flow: 1500, pages: 0, events: 0, evidence: 0, threads: 0 },
                    }),
                }),
            );
            const card = await spentCard(characters, {
                maximum: 10000,
                lanes: retrieved.lanes,
                storyDate: retrieved.storyDate,
                currentTurn: retrieved.currentTurn,
            });
            return card.stable
                .split("\n")
                .filter((line) => line.startsWith("[m:flow:"))
                .map((line) => line.match(/^\[m:flow:([^\]]+)\]/)![1]);
        };

        const renderEventsOrder = async (ordered: MemoryEvent[]) => {
            const retrieved = await retrieveLanes(
                h.host,
                input({
                    entries,
                    events: ordered,
                    window: { start: 2, dropped: new Set([0, 1]) },
                    settings: settings({
                        flowEvents: 0,
                        flowKeyLineEvents: 0,
                        laneTargets: { flow: 0, pages: 0, events: 1500, evidence: 0, threads: 0 },
                    }),
                }),
            );
            const card = await spentCard(characters, {
                maximum: 10000,
                lanes: retrieved.lanes,
                storyDate: retrieved.storyDate,
                currentTurn: retrieved.currentTurn,
            });
            return card.volatile
                .split("\n")
                .filter((line) => line.startsWith("[m:"))
                .map((line) => line.match(/^\[m:([^\]]+)\]/)![1]);
        };

        const expected = ["z-first", "a-second", "a-afternoon", "b-dusk"];
        for (const permutation of [
            baseEvents,
            baseEvents.toReversed(),
            [baseEvents[2], baseEvents[1], baseEvents[3], baseEvents[0]],
        ]) {
            expect(await renderFlowOrder(permutation)).toEqual(expected);
            expect(await renderEventsOrder(permutation)).toEqual(expected);
        }
    });
});

describe("trailing current-point anchor and frame accounting", () => {
    const storyDate: MemoryStoryDate = { year: 2025, month: 4, day: 3 };

    it.each([false, true])(
        "places the single trailing anchor only in volatile for volatileBeforeLastUser=%s across anchor variants",
        async (volatileBeforeLastUser) => {
            const cases: {
                storyDate?: MemoryStoryDate;
                currentTurn?: number;
                expectedAnchor?: string;
            }[] = [
                { storyDate, currentTurn: 5, expectedAnchor: "Current point: Turn 5; story date 2025-04-03." },
                { storyDate, currentTurn: undefined, expectedAnchor: "Story date at the newest record: 2025-04-03." },
                { storyDate: undefined, currentTurn: 5, expectedAnchor: "Current point: Turn 5." },
                { storyDate: undefined, currentTurn: undefined, expectedAnchor: undefined },
            ];
            for (const variant of cases) {
                const card = await spentCard(characters, {
                    maximum: 10000,
                    storyDate: variant.storyDate,
                    currentTurn: variant.currentTurn,
                    volatileBeforeLastUser,
                    lanes: [
                        {
                            lane: "required",
                            target: 1000,
                            items: [candidate("required", "scene", "[m:scene] Scene | place: Harbor")],
                        },
                        {
                            lane: "flow",
                            target: 1000,
                            items: [candidate("flow", "ev1", "[m:flow:ev1] Turn 1: Arrival", 1)],
                        },
                        {
                            lane: "events",
                            target: 1000,
                            items: [candidate("events", "ev0", "[m:ev0] Turn 1: Start: Begun", 0)],
                        },
                    ],
                });

                expect(card.stable).not.toContain("Current point:");
                expect(card.stable).not.toContain("Story date at the newest record:");
                if (variant.expectedAnchor) {
                    expect(card.volatile.endsWith(variant.expectedAnchor)).toBe(true);
                    expect(card.volatile.split(variant.expectedAnchor)).toHaveLength(2);
                } else {
                    expect(card.volatile).not.toContain("Current point:");
                    expect(card.volatile).not.toContain("Story date at the newest record:");
                }
            }
        },
    );

    it.each([false, true])(
        "returns an empty zero-token card when no items are admitted even with storyDate and currentTurn set (apart=%s)",
        async (volatileBeforeLastUser) => {
            const overheadTokenizer: MemoryTokenizer = { tokenizeChat: async ({ content }) => content.length + 4 };
            for (const itemsList of [[], [candidate("events", "ev1", "[m:ev1] Turn 1: Event: Body")]]) {
                const card = await spentCard(overheadTokenizer, {
                    maximum: 10,
                    storyDate,
                    currentTurn: 7,
                    volatileBeforeLastUser,
                    lanes: [{ lane: "events", target: 1000, items: itemsList }],
                });
                expect(card).toMatchObject({ stable: "", volatile: "", tokens: 0, items: [] });
            }
        },
    );

    it.each([false, true])(
        "charges message overhead and anchor accurately in preflight and required refusal (apart=%s)",
        async (volatileBeforeLastUser) => {
            // Non-zero per-message overhead verifies volatile transition from empty to non-empty is charged.
            const MESSAGE_OVERHEAD = 4;
            const tokenizer: MemoryTokenizer = {
                tokenizeChat: async ({ content }) => content.length + MESSAGE_OVERHEAD,
            };
            const sceneLine = "[m:scene] Scene | place: Gate";
            const anchorText = "Current point: Turn 4; story date 2025-04-03.";
            const stable = volatileBeforeLastUser ? RULE_HEADER : `${RULE_HEADER}\n\nCurrent facts:\n${sceneLine}`;
            const volatile = volatileBeforeLastUser ? `Current facts:\n${sceneLine}\n\n${anchorText}` : anchorText;
            const exactRequiredTokens =
                stripCardItemTags(stable).length +
                MESSAGE_OVERHEAD +
                stripCardItemTags(volatile).length +
                MESSAGE_OVERHEAD;
            const lanes: Lane<LaneCandidate>[] = [
                {
                    lane: "required",
                    target: 500,
                    items: [candidate("required", "scene", sceneLine)],
                },
                {
                    lane: "events",
                    target: 500,
                    items: [],
                },
            ];

            // 1 token below exact required fit: both preflight and build refuse with matching token counts.
            const refusal = {
                type: "requiredOverLimit",
                tokens: exactRequiredTokens,
                limit: exactRequiredTokens - 1,
                pages: [{ id: "scene", tokens: stripCardItemTags(sceneLine).length }],
            };
            const opts = { lanes, storyDate, currentTurn: 4, volatileBeforeLastUser };
            expect(await preflightMemoryCard(tokenizer, { ...opts, maximum: exactRequiredTokens - 1 })).toEqual(
                refusal,
            );
            expect(await buildMemoryCard(tokenizer, { ...opts, maximum: exactRequiredTokens - 1 })).toEqual(refusal);

            // At exact required fit: required passes, but optional events heading needs extra room so embeddings stay off.
            expect(await preflightMemoryCard(tokenizer, { ...opts, maximum: exactRequiredTokens })).toEqual({
                type: "ready",
                embeddings: false,
            });
            const card = await spentCard(tokenizer, { ...opts, maximum: exactRequiredTokens });
            expect(card).toMatchObject({ stable, volatile, tokens: exactRequiredTokens });

            // Optional frame exact boundary with events heading + anchor.
            const volatileWithEvents = volatileBeforeLastUser
                ? `Current facts:\n${sceneLine}\n\nEarlier events:\n\n${anchorText}`
                : `Earlier events:\n\n${anchorText}`;
            const optionalFrameTokens =
                stripCardItemTags(stable).length +
                MESSAGE_OVERHEAD +
                stripCardItemTags(volatileWithEvents).length +
                MESSAGE_OVERHEAD;
            expect(await preflightMemoryCard(tokenizer, { ...opts, maximum: optionalFrameTokens })).toEqual({
                type: "ready",
                embeddings: false,
            });
            expect(await preflightMemoryCard(tokenizer, { ...opts, maximum: optionalFrameTokens + 1 })).toEqual({
                type: "ready",
                embeddings: true,
            });
        },
    );

    it("never undercounts budget when volatileBeforeLastUser=false joins stable and volatile into one system entry", async () => {
        const h = harness();
        const MESSAGE_OVERHEAD = 5;
        const tokenizer: MemoryTokenizer = {
            tokenizeChat: async ({ content }) => content.length + MESSAGE_OVERHEAD,
        };
        const messages = makeMessages(2, "Continue.");
        const scene = page("scene", { type: "scene", sections: [section("place", "Harbor")] });
        const req = selectionInput(h.host, messages, {
            volatileBeforeLastUser: false,
            flowEvents: 0,
            laneTargets: { flow: 0, pages: 0, events: 0, evidence: 0, threads: 0 },
            memoryBudgetTokens: 1000,
            tokenizer,
        });
        req.currentTokens = messages.reduce((sum, { data }) => sum + data.length + MESSAGE_OVERHEAD, 0);

        const selected = await selectMemory(req, { events: [], pages: [scene], threads: [], stage: [] });
        expect(selected.type).toBe("selected");
        if (selected.type !== "selected") throw new Error("Expected selected");

        expect(selected.volatile).toBeNull();
        const cardEntry = selected.chats.find(({ memo }) => memo === "supaMemory")!;
        expect(cardEntry.content).toContain("Current facts:\n[m:scene]");
        expect(cardEntry.content.endsWith("Current point: Turn 3.")).toBe(true);
        expect(cardEntry.content.split("Current point: Turn 3.")).toHaveLength(2);
        const actualCardTokens = await tokenizer.tokenizeChat({
            ...cardEntry,
            content: stripCardItemTags(cardEntry.content),
        });
        expect(actualCardTokens).toBeLessThanOrEqual(selected.budget.maximum);
        expect(selected.currentTokens).toBe(req.currentTokens + actualCardTokens);
    });
});

describe("deterministic rendering and lane invariants", () => {
    it("renders byte-identical pageLine output across input permutations for typed and free-heading pages while keeping privateTo holder first", () => {
        const typedParts: PageLineParts = {
            present: ["Cara", "Ada", "Ben", "Ada"],
            sections: [
                { heading: "currentState", body: "At the north gate" },
                { heading: "identity", body: "Scout captain" },
                { heading: "customLegacy", body: "Extra note", disputed: true },
            ],
            relationships: [
                { label: "Rowan", standing: "Rival" },
                { label: "Ben", standing: "Ally", disputed: true },
                { label: "Ben", standing: "Ally", disputed: false },
            ],
            entries: [
                { slot: "inventory", label: "Lantern", text: "Brass oil lamp" },
                { slot: "condition", label: "Fatigue", text: "Exhausted" },
                { slot: "inventory", label: "Blade", targetTitle: "Silver Blade", text: "Sheathed" },
                { slot: "abilities", label: "Tracking", text: "Reads snow trails" },
            ],
            knowledge: [
                { fact: "The vault opens at dusk", stance: "knows", privateTo: ["Ada", "Rowan", "Ben"] },
                { fact: "The bridge is mined", stance: "believes" },
                { fact: "The vault opens at dusk", stance: "knows", privateTo: ["Ada", "Cara", "Ben"] },
            ],
            unaware: ["Ben lost the seal", "The east tunnel collapsed", "Ben lost the seal"],
        };

        const permutedTyped: PageLineParts = {
            present: ["Ben", "Cara", "Ada"],
            sections: [typedParts.sections[2], typedParts.sections[0], typedParts.sections[1]],
            relationships: [typedParts.relationships![2], typedParts.relationships![0], typedParts.relationships![1]],
            entries: [typedParts.entries![3], typedParts.entries![2], typedParts.entries![0], typedParts.entries![1]],
            knowledge: [
                { fact: "The vault opens at dusk", stance: "knows", privateTo: ["Ada", "Ben", "Cara"] },
                typedParts.knowledge[1],
                { fact: "The vault opens at dusk", stance: "knows", privateTo: ["Ada", "Ben", "Rowan"] },
            ],
            unaware: ["The east tunnel collapsed", "Ben lost the seal"],
        };

        const renderedA = pageLine({ id: "ada", title: "Ada", type: "character" }, typedParts);
        const renderedB = pageLine({ id: "ada", title: "Ada", type: "character" }, permutedTyped);
        expect(renderedA).toBe(renderedB);

        // Typed character prose slots follow schema order (identity before currentState, unknown after).
        expect(renderedA.indexOf("identity:")).toBeLessThan(renderedA.indexOf("currentState:"));
        expect(renderedA.indexOf("currentState:")).toBeLessThan(renderedA.indexOf("customLegacy (disputed):"));

        // Typed entry slots follow schema order (condition -> abilities -> inventory).
        expect(renderedA.indexOf("condition:")).toBeLessThan(renderedA.indexOf("abilities:"));
        expect(renderedA.indexOf("abilities:")).toBeLessThan(renderedA.indexOf("inventory:"));

        // privateTo keeps holder ("Ada") first and sorts non-holder others canonically.
        expect(renderedA).toContain("(private to Ada, also known to Ben, Cara)");
        expect(renderedA).toContain("(private to Ada, also known to Ben, Rowan)");

        // Free-heading note page sorts sections canonically by codepoint regardless of input order.
        const noteA = pageLine(
            { id: "note1", title: "Field Notes", type: "note" },
            {
                present: [],
                sections: [
                    { heading: "Zeta", body: "Last" },
                    { heading: "Alpha", body: "First" },
                    { heading: "Middle", body: "Second" },
                ],
                knowledge: [],
                unaware: [],
            },
        );
        const noteB = pageLine(
            { id: "note1", title: "Field Notes", type: "note" },
            {
                present: [],
                sections: [
                    { heading: "Middle", body: "Second" },
                    { heading: "Zeta", body: "Last" },
                    { heading: "Alpha", body: "First" },
                ],
                knowledge: [],
                unaware: [],
            },
        );
        expect(noteA).toBe(noteB);
        expect(noteA).toBe("[m:note1] Field Notes | Alpha: First | Middle: Second | Zeta: Last");
    });

    it("normalizes whitespace differences across all pageLine fields without changing rendered bytes or privateTo order", () => {
        const clean = pageLine(
            { id: "ada", title: "Ada", type: "character" },
            {
                present: ["Cara Lee", "Cara Adams"],
                sections: [
                    { heading: "currentState", body: "Waiting by the gate" },
                    { heading: "identity", body: "Scout captain" },
                ],
                relationships: [{ label: "Ben", standing: "Trusted ally" }],
                entries: [{ slot: "inventory", label: "Iron Key", targetTitle: "Iron Key", text: "In pocket" }],
                knowledge: [
                    {
                        fact: "The key is silver",
                        stance: "knows",
                        privateTo: ["Ada", "Cara Adams", "Cara Lee"],
                    },
                ],
                unaware: ["The door is unlocked"],
            },
        );

        const messy = pageLine(
            { id: "ada", title: "  Ada\n ", type: "character" },
            {
                present: ["  Cara\nLee ", "Cara   Adams"],
                sections: [
                    { heading: "  currentState ", body: "Waiting\nby   the gate" },
                    { heading: "identity", body: "  Scout\tcaptain  " },
                ],
                relationships: [{ label: "  Ben ", standing: "Trusted\n  ally" }],
                entries: [{ slot: "inventory", label: "Iron\nKey", targetTitle: "  Iron Key ", text: "In\tpocket" }],
                knowledge: [
                    {
                        fact: "  The key\nis   silver  ",
                        stance: "knows",
                        privateTo: ["  Ada ", "Cara\nLee", "Cara   Adams"],
                    },
                ],
                unaware: ["  The door\nis  unlocked  "],
            },
        );

        expect(messy).toBe(clean);
    });

    it("preserves dialogue order in keyLines instead of sorting quotes alphabetically", () => {
        const ev = {
            id: "dialogue",
            title: "Argument",
            summary: "They argued at the gate.",
            storyTime: { text: "Dusk" },
            keyLines: [
                { speaker: "Zoe", text: "Wait for me!" },
                { speaker: "Ada", text: "Already leaving." },
                { speaker: "Ben", text: "Calm down, both of you." },
            ],
        };
        const expectedTail = '"Wait for me!" (Zoe) "Already leaving." (Ada) "Calm down, both of you." (Ben)';
        expect(eventLine(ev, "2025-04-01", 2)).toBe(
            `[m:dialogue] Turn 2: (2025-04-01, Dusk) Argument: They argued at the gate. ${expectedTail}`,
        );
        expect(flowEventLine(ev, 2, "2025-04-01")).toBe(
            `[m:flow:dialogue] Turn 2: (2025-04-01, Dusk) Argument: They argued at the gate. ${expectedTail}`,
        );
    });

    it("breaks equal-order ties deterministically in buildMemoryCard regardless of candidate array permutation", async () => {
        const a = candidate("events", "ev-a", "[m:ev-a] Turn 1: Alpha: First", 5);
        const b = candidate("events", "ev-b", "[m:ev-b] Turn 1: Beta: Second", 5);
        const c = candidate("events", "ev-c", "[m:ev-c] Turn 1: Gamma: Third", 5);
        const card1 = await spentCard(characters, {
            maximum: 10000,
            lanes: [{ lane: "events", target: 1000, items: [c, a, b] }],
        });
        const card2 = await spentCard(characters, {
            maximum: 10000,
            lanes: [{ lane: "events", target: 1000, items: [b, c, a] }],
        });
        expect(card1.volatile).toBe(card2.volatile);
        expect(card1.volatile.split("\n").slice(1)).toEqual([a.line, b.line, c.line]);
    });

    it("keeps flow full, flow plain, flow title, and events full distinct with no duplicate full event through assemblePrompt and token recheck", async () => {
        const messages: Message[] = [
            { chatId: "u1", role: "user", data: "Start at the gate." },
            { chatId: "c1", role: "char", data: "The gate opened with a bronze key." },
            { chatId: "u2", role: "user", data: "Continue to the bridge." },
            { chatId: "c2", role: "char", data: "We crossed the bridge together." },
            { chatId: "u3", role: "user", data: "Walk to the harbor." },
            { chatId: "c3", role: "char", data: "Arrived at the quiet harbor." },
            { chatId: "u4", role: "user", data: "Remember what happened at the gate and bridge?" },
        ];
        const gateEvent = event("gate", [], {
            title: "Gate opened",
            summary: "Ada unlocked the bronze gate.",
            storyTime: { text: "Dawn", date: { year: 2025, month: 4, day: 1 } },
            keyLines: [{ speaker: "Ada", text: "The bronze key fits." }],
            sources: [
                { messageId: "u1", index: 0, hash: messageSourceHash(messages[0]) },
                { messageId: "c1", index: 1, hash: messageSourceHash(messages[1]) },
            ],
        });
        const bridgeEvent = event("bridge", [], {
            title: "Bridge crossing",
            summary: "The party crossed the narrow bridge.",
            storyTime: { text: "Noon", date: { year: 2025, month: 4, day: 2 } },
            keyLines: [{ speaker: "Ben", text: "Do not look down." }],
            sources: [
                { messageId: "u2", index: 2, hash: messageSourceHash(messages[2]) },
                { messageId: "c2", index: 3, hash: messageSourceHash(messages[3]) },
            ],
        });
        const harborEvent = event("harbor", [], {
            title: "Harbor arrival",
            summary: "Reached the harbor.",
            storyTime: { text: "Dusk", date: { year: 2025, month: 4, day: 3 } },
            sources: [
                { messageId: "u3", index: 4, hash: messageSourceHash(messages[4]) },
                { messageId: "c3", index: 5, hash: messageSourceHash(messages[5]) },
            ],
        });

        // First verify lane-level distinction and non-duplication when flow admits bridge (timeline) + harbor (recent)
        // and events recalls gate (full).
        const h = harness();
        const retrieved = await retrieveLanes(
            h.host,
            input({
                entries: toEntries(messages).entries,
                events: [gateEvent, bridgeEvent, harborEvent],
                window: { start: 4, dropped: new Set([0, 1, 2, 3]) },
                settings: settings({
                    flowEvents: 2,
                    flowKeyLineEvents: 1,
                    laneTargets: { flow: 1500, pages: 0, events: 1500, evidence: 0, threads: 0 },
                }),
            }),
        );
        const fullCard = await spentCard(characters, {
            maximum: 10000,
            lanes: retrieved.lanes,
            storyDate: retrieved.storyDate,
            currentTurn: retrieved.currentTurn,
            volatileBeforeLastUser: true,
        });
        const timelineIds = fullCard.items
            .filter(({ lane, reason }) => lane === "flow" && reason === "timeline")
            .map(({ id }) => id);
        const eventsIds = fullCard.items.filter(({ lane }) => lane === "events").map(({ id }) => id);
        expect(timelineIds).toEqual(["bridge", "gate"]);
        expect(eventsIds).toEqual([]);
        expect(fullCard.items).toContainEqual(
            expect.objectContaining({ id: "harbor", lane: "flow", reason: "recent" }),
        );
        // Full bridge line (in key-line window) stays volatile; settled older gate line moves to stable; harbor is title-only in volatile.
        expect(fullCard.hasPrefixItems).toBe(true);
        expect(fullCard.stable).toContain("Turn 1: (2025-04-01, Dawn) Gate opened: Ada unlocked the bronze gate.");
        expect(fullCard.stable).not.toContain("The bronze key fits.");
        expect(fullCard.volatile).toContain(
            'Turn 2: (2025-04-02, Noon) Bridge crossing: The party crossed the narrow bridge. "Do not look down." (Ben)',
        );
        expect(fullCard.volatile).not.toContain("Gate opened:");
        expect(fullCard.volatile).not.toContain("The bronze key fits.");
        expect(fullCard.volatile).toContain("Turn 3: (2025-04-03) Harbor arrival");
        expect(fullCard.volatile).not.toContain("Reached the harbor.");

        // End-to-end through assemblePrompt + tag stripping + token recheck.
        const preset = createHypaV3Preset(
            "Structured",
            {
                budgetMode: "tokens",
                memoryBudgetTokens: 1500,
                structured: {
                    windowTurns: 1,
                    flowEvents: 2,
                    flowKeyLineEvents: 1,
                    volatileBeforeLastUser: true,
                    laneSplit: "manual",
                    laneTargets: { flow: 800, pages: 0, events: 800, evidence: 0, threads: 0 },
                },
            },
            "structured-determinism",
        );
        const assembly = contextAssembly({
            messages: messages.map(({ chatId, role, data }) => ({ chatId: chatId!, role, data })),
            maxContext: 4000,
            hypaV3: true,
            embeddings: h.host.embeddings,
            memoryJob: {
                ...selectOnlyJob,
                structuredMemory: {
                    ...selectOnlyJob.structuredMemory,
                    records: () => ({
                        events: [gateEvent, bridgeEvent, harborEvent],
                        facts: [],
                        threads: [],
                        pages: [],
                        stage: [],
                        runs: [],
                        paused: false,
                    }),
                },
            },
            db: {
                memoryAlgorithmType: "structuredMemory",
                hypaModel: h.host.db.hypaModel,
                hypaCustomSettings: h.host.db.hypaCustomSettings,
                hypaV3Presets: [preset],
                hypaV3PresetId: preset.id,
            },
        });
        const assembled = await assemblePrompt(assembly.host, {
            chatAdditonalTokens: 3,
            continue: false,
            generationId: "determinism-e2e",
            stageTimings: { stage1Duration: 0, stage2Duration: 0 },
        });
        expect(assembled.type).toBe("prompt");
        if (assembled.type !== "prompt") throw new Error(JSON.stringify(assembled));

        const joinedPrompt = assembled.formated.map(({ content }) => content).join("\n");
        // Item tags stripped before request.
        expect(joinedPrompt).not.toContain("[m:");
        // Each full event appears exactly once, with stable Turn N and absolute date, and single trailing anchor.
        expect(joinedPrompt.split("Bridge crossing: The party crossed the narrow bridge.")).toHaveLength(2);
        expect(joinedPrompt.split("Gate opened: Ada unlocked the bronze gate.")).toHaveLength(2);
        expect(joinedPrompt.split("Turn 3: (2025-04-03) Harbor arrival")).toHaveLength(2);
        expect(joinedPrompt.split("Current point: Turn 4; story date 2025-04-03.")).toHaveLength(2);
    });

    it("computes event turn numbers in O(entries + events) without quadratic rescanning while preserving greeting, blank, waiting-user, continue, undated, and multi-event semantics", async () => {
        const count = 400;
        let entryReads = 0;
        const greetingSource = { fmIndex: 0, hash: "g0" };
        const rawEntries = [
            { messageId: undefined, role: "char" as const, text: "Welcome greeting", greeting: greetingSource },
            ...Array.from({ length: count }, (_, idx) => [
                entry(`u${idx + 1}`, `User turn ${idx + 1}`, "user"),
                entry(`a${idx + 1}`, idx === 2 ? "   " : `Reply turn ${idx + 1}`, "char"),
            ]).flat(),
            entry("u-wait", "Waiting question", "user"),
        ];
        const countedEntries = new Proxy(rawEntries, {
            get(target, prop, receiver) {
                if (typeof prop === "string" && /^\d+$/.test(prop)) {
                    entryReads++;
                }
                return Reflect.get(target, prop, receiver);
            },
        });

        const events: MemoryEvent[] = [
            // Greeting-only event -> Turn 0.
            event("e-greet", [], { greeting: greetingSource, title: "Greeting" }),
            // Multiple events on the same turn (a1, index 2 -> Turn 1), including undated.
            event("e-t1a", ["a1"], { createdRevision: 1, title: "FirstA" }),
            event("e-t1b", ["a1"], { createdRevision: 2, title: "FirstB", storyTime: { text: "" } }),
            // Events across all 400 replies; reply a3 is blank so a3 shares Turn 2 with a2, and a4 is Turn 3.
            ...Array.from({ length: count - 1 }, (_, idx) =>
                event(`e-${idx + 2}`, [`a${idx + 2}`], { title: `Ev${idx + 2}` }),
            ),
        ];

        const prepared = await prepareRetrieval(
            input({
                entries: countedEntries,
                events,
                window: { start: rawEntries.length - 6, dropped: new Set() },
            }),
        );

        // Quadratic rescanning would touch ~160,000+ indices for 400 events x 800 entries;
        // linear prefix-sum lookup stays under 10x entries.length.
        expect(entryReads).toBeLessThan(rawEntries.length * 10);

        const byId = new Map(prepared.placed.map((p) => [p.event.id, p]));
        expect(byId.get("e-greet")?.turn).toBe(0);
        expect(byId.get("e-t1a")?.turn).toBe(1);
        expect(byId.get("e-t1b")?.turn).toBe(1);
        expect(byId.get("e-2")?.turn).toBe(2);
        // a3 was blank -> still Turn 2; a4 is Turn 3.
        expect(byId.get("e-3")?.turn).toBe(2);
        expect(byId.get("e-4")?.turn).toBe(3);
        expect(byId.get(`e-${count}`)?.turn).toBe(count - 1);
        // Waiting user at end adds +1 to completed replies (count - 1 blank = count - 1 -> currentTurn = count).
        expect(prepared.currentTurn).toBe(count);
        // Same-turn events keep deterministic chronological order by createdRevision.
        expect(byId.get("e-t1a")!.chronologicalOrder).toBeLessThan(byId.get("e-t1b")!.chronologicalOrder);
    });
});
