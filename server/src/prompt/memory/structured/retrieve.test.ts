// @vitest-environment node
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import type { Message } from "../../../../../shared/database.ts";
import { createHypaV3Preset } from "../../../../../shared/hypaV3Presets.ts";
import type { OpenAIChat } from "../../../../../shared/openai.ts";
import {
    coveredMessages,
    MEMORY_GREETING_EVIDENCE_ID,
    normalizeStructuredMemorySettings,
    type MemoryEvent,
    type MemoryFact,
    type MemoryKnowledge,
    type MemoryPage,
    type MemorySection,
    type MemoryThread,
} from "../../../../../shared/structuredMemory.ts";
import { messageSourceHash } from "../../../data/memoryStore.ts";
import { createVectorCache } from "../../../data/vectorCache.ts";
import { memoryRecords } from "../../../tests/memoryFixtures.ts";
import { createEmbeddings, HypaProcesser } from "../../embeddings.ts";
import type { MemoryHost } from "../host.ts";
import { buildMemoryCard } from "./card.ts";
import type { ReadEntry } from "./lanes.ts";
import {
    eventVectorTexts,
    recordVectorTexts,
    readsAsPast,
    RETRIEVAL_LIMITS,
    retrieveLanes,
    prepareRetrieval,
    shareRecordEmbeddingAllowance,
} from "./retrieve.ts";
import { readEntries, selectMemory, type MemorySelectionInput } from "./step.ts";
import { recordedMessages } from "./window.ts";

const event = (id: string, sources = ["old"], fields: Partial<MemoryEvent> = {}): MemoryEvent => ({
    ...memoryRecords([id], id).events[0],
    createdRevision: 1,
    // Deliberately stale stored indices: retrieval must use current message positions.
    sources: sources.map((messageId) => ({ messageId, index: 999, hash: "stored-hash" })),
    ...fields,
});
const entry = (messageId: string, text = messageId, role: ReadEntry["role"] = "char"): ReadEntry => ({
    messageId,
    role,
    text,
});
const section = (heading: string, body: string, updatedAt = 1): MemorySection => ({
    heading,
    body,
    updatedAt,
    provenance: [],
    sources: [],
    locked: false,
});
const page = (id: string, fields: Partial<MemoryPage> = {}): MemoryPage => ({
    ...memoryRecords([id], id).pages[0],
    sections: [section("currentState", `${id} state`)],
    ...fields,
});
const fact = (pageId: string, text: string, fields: Partial<MemoryKnowledge> = {}): MemoryKnowledge => ({
    pageId,
    fact: text,
    stance: "knows",
    quote: text,
    ...fields,
});
const memoryFact = (
    id: string,
    text: string,
    holders: MemoryFact["holders"],
    fields: Partial<MemoryFact> = {},
): MemoryFact => ({
    id,
    fact: text,
    visibility: "common",
    holders,
    quote: text,
    provenance: ["memory"],
    sources: [],
    locked: false,
    updatedAt: 1,
    ...fields,
});
const pageSettings = () => settings({ laneTargets: { flow: 0, pages: 1000, events: 0, evidence: 0, threads: 0 } });
type Input = Parameters<typeof retrieveLanes>[1];
const settings = (fields: Partial<Input["settings"]> = {}) =>
    normalizeStructuredMemorySettings({
        flowEvents: 0,
        laneTargets: { flow: 0, pages: 0, events: 1000, evidence: 0, threads: 0 },
        ...fields,
    });
/** Retrieval with the settings' stored counts as its targets, as a manual split resolves them. */
function input(fields: Partial<Input> = {}): Input {
    const base = {
        events: [event("memory")],
        threads: [],
        pages: [],
        entries: [entry("old"), entry("query", "Continue.", "user"), entry("reply", "All right.")],
        window: { start: 1, dropped: new Set([0]) },
        stage: [],
        settings: settings(),
        ...fields,
    };
    return { ...base, targets: fields.targets ?? base.settings.laneTargets };
}
const items = (result: Awaited<ReturnType<typeof retrieveLanes>>, lane: string) =>
    result.lanes.find((row) => row.lane === lane)!.items;
async function spentCard({ lanes, storyDate }: Awaited<ReturnType<typeof retrieveLanes>>, maximum: number) {
    const card = await buildMemoryCard({ tokenizeChat: async () => 1 }, { maximum, lanes, storyDate });
    if (card.type !== "card") throw new Error("The required lane refused");
    return card;
}

/** Real embedding service and SQLite cache; only the provider and cancellation port are scripted. */
function harness(vector: (text: string) => number[] = () => [1, 0]) {
    const dir = mkdtempSync(path.join(os.tmpdir(), "structured-read-"));
    const cache = createVectorCache({ file: path.join(dir, "vectors.sqlite"), now: () => 1000 });
    onTestFinished(() => {
        cache.close();
        rmSync(dir, { recursive: true, force: true });
    });
    const calls: string[][] = [];
    const control: { error?: Error; cancelled?: Error; afterFetch?: () => void } = {};
    const db = {
        hypaModel: "custom",
        hypaCustomSettings: { url: "https://embed.test/v1/", key: 'private"key&x', model: "retrieval-model" },
        voyageApiKey: "",
    } as MemoryHost["db"];
    const unexpectedWorker = async (): Promise<never> => {
        throw new Error("Unexpected local model call");
    };
    const embeddings = createEmbeddings({
        cache,
        transformers: {
            runEmbedding: unexpectedWorker,
            runSummarizer: unexpectedWorker,
            runImageCaption: unexpectedWorker,
            runTextGeneration: unexpectedWorker,
            dispose: async () => {},
        },
        fetchImpl: async (_url, init) => {
            const body = JSON.parse(String(init?.body)) as { input: string | string[] };
            const texts = Array.isArray(body.input) ? body.input : [body.input];
            calls.push(texts);
            control.afterFetch?.();
            if (control.error) throw control.error;
            return new Response(JSON.stringify({ data: texts.map((text) => ({ embedding: vector(text) })) }));
        },
    }).forJob({ db, signal: new AbortController().signal, supaMemoryKey: "memory-secret" });
    const host: Pick<MemoryHost, "db" | "embeddings" | "fence"> = {
        db,
        embeddings,
        fence: () => {
            if (control.cancelled) throw control.cancelled;
        },
    };
    return { host, calls, control };
}

it("places events by valid sources and ignores non-object sources when deciding retrieval eligibility", async () => {
    const old = event("recorded", ["old"]);
    const recent = event("current", ["reply"]);
    for (const recorded of [old, recent]) {
        recorded.sources = [null, "legacy", [], ...recorded.sources] as unknown as MemoryEvent["sources"];
    }
    const events = [old, recent];
    const before = structuredClone(events);

    const prepared = await prepareRetrieval(input({ events }));

    expect(prepared.placed.map(({ event, place }) => [event.id, place])).toEqual([
        ["recorded", 0],
        ["current", 2],
    ]);
    expect(prepared.eligible.map(({ event }) => event.id)).toEqual(["recorded"]);
    expect(events).toEqual(before);
});

describe("retrieved story dates", () => {
    it("recomputes the newest valid placed date, including raw records, stored ties and greetings", async () => {
        const { host } = harness();
        const greeting = { fmIndex: -1, hash: "opening" };
        const dated = (year: number, month: number, day: number) => ({
            text: "Story time",
            date: { year, month, day },
        });
        const first = event("first-at-place", ["recent"], { storyTime: dated(2025, 4, 2) });
        const last = event("last-at-place", ["old", "recent"], { storyTime: dated(2025, 4, 3) });
        const request = input({
            entries: [
                { messageId: undefined, greeting, text: "Opening", role: "char" },
                entry("old"),
                entry("recent"),
                entry("newest"),
            ],
            window: { start: 2, dropped: new Set([0, 1]) },
            settings: settings({ laneTargets: { flow: 0, pages: 0, events: 0, evidence: 0, threads: 0 } }),
            events: [
                first,
                last,
                event("older-stored-last", ["old"], { storyTime: dated(2025, 3, 31) }),
                event("opening", [], { greeting, storyTime: { text: "Opening", date: { month: 10, day: 15 } } }),
                event("undated-newest", ["newest"]),
                event("invalid-newest", ["newest"], { storyTime: dated(2025, 2, 30) }),
                event("stale", ["newest"], { status: "stale", storyTime: dated(2026, 1, 1) }),
                event("retracted", ["newest"], { status: "retracted", storyTime: dated(2026, 2, 1) }),
                event("suppressed", ["newest"], { suppressed: true, storyTime: dated(2026, 3, 1) }),
                event("missing-source", ["missing"], { storyTime: dated(2026, 4, 1) }),
            ],
        });
        const checkDate = async (date: Input["events"][number]["storyTime"]["date"]) => {
            const prepared = await prepareRetrieval(request);
            expect(prepared.storyDate).toEqual(date);
            expect((await retrieveLanes(host, request, { prepared })).storyDate).toEqual(date);
        };
        await checkDate({ year: 2025, month: 4, day: 3 });
        last.status = "retracted";
        await checkDate({ year: 2025, month: 4, day: 2 });
        first.suppressed = true;
        await checkDate({ year: 2025, month: 3, day: 31 });
        request.entries = request.entries.filter(({ messageId }) => messageId !== "old");
        await checkDate({ month: 10, day: 15 });
        request.entries = request.entries.filter((entry) => !entry.greeting);
        await checkDate(undefined);
    });

    it("labels events, flow titles and both full forms from the story date without embedding labels", async () => {
        const h = harness();
        const recent = event("recent", ["recent"], {
            summary: "recent summary",
            storyTime: { text: "3월 31일 저녁", date: { year: 2025, month: 3, day: 31 } },
            keyLines: [{ speaker: "Ada", text: "Stay here." }],
        });
        const result = await retrieveLanes(
            h.host,
            input({
                entries: [entry("future"), entry("early"), entry("recent"), entry("now"), entry("undated")],
                window: { start: 3, dropped: new Set([0, 1, 2]) },
                settings: settings({
                    flowEvents: 2,
                    flowKeyLineEvents: 3,
                    laneTargets: { flow: 1500, pages: 0, events: 1000, evidence: 0, threads: 0 },
                }),
                events: [
                    event("future", ["future"], {
                        storyTime: { text: "Tomorrow", date: { year: 2025, month: 4, day: 4 } },
                    }),
                    event("early", ["early"], {
                        storyTime: { text: "3월 17일 저녁", date: { year: 2025, month: 3, day: 17 } },
                    }),
                    recent,
                    event("now", ["now"], { storyTime: { text: "Today", date: { year: 2025, month: 4, day: 3 } } }),
                    event("undated", ["undated"]),
                ],
            }),
        );
        expect(result.storyDate).toEqual({ year: 2025, month: 4, day: 3 });
        const flow = result.lanes.find(({ lane }) => lane === "flow")!;
        expect(flow.items.map(({ line }) => line)).toEqual([
            "[m:flow:undated] 1 turn ago: undated",
            "[m:flow:now] 2 turns ago: (same day) now",
            "[m:flow:recent] 3 turns ago: (3 days ago) recent",
            "[m:flow:early] 4 turns ago: (2 weeks ago) early",
            "[m:flow:future] 5 turns ago: future",
        ]);
        expect(flow.flow?.full.find(({ id }) => id === "recent")).toMatchObject({
            line: '[m:flow:recent] 3 turns ago: (3 days ago, 3월 31일 저녁) recent: recent summary "Stay here." (Ada)',
            plain: { line: "[m:flow:recent] 3 turns ago: (3 days ago, 3월 31일 저녁) recent: recent summary" },
        });
        expect(flow.flow?.full.find(({ id }) => id === "future")?.line).toBe(
            "[m:flow:future] 5 turns ago: (Tomorrow) future: future",
        );
        expect(items(result, "events").map(({ line }) => line)).toEqual([
            '[m:recent] (3 days ago, 3월 31일 저녁) recent: recent summary "Stay here." (Ada)',
            "[m:early] (2 weeks ago, 3월 17일 저녁) early: early",
            "[m:future] (Tomorrow) future: future",
        ]);
        expect(eventVectorTexts(recent)).toEqual(["recent summary", "Stay here."]);
        expect(h.calls.flat().join("\n")).not.toMatch(/same day|days ago|weeks ago/);
    });

    it("preserves the existing lines and header when no placed event has a valid date", async () => {
        const { host } = harness();
        const result = await retrieveLanes(
            host,
            input({
                events: [
                    event("undated"),
                    event("invalid", ["old"], {
                        storyTime: { text: "Evening", date: { year: 2025, month: 2, day: 29 } },
                    }),
                ],
                settings: settings({ flowEvents: 2 }),
            }),
        );
        expect(result.storyDate).toBeUndefined();
        expect(items(result, "flow").map(({ line }) => line)).toEqual([
            "[m:flow:invalid] 2 turns ago: invalid",
            "[m:flow:undated] 2 turns ago: undated",
        ]);
        expect(items(result, "events").map(({ line }) => line)).toEqual([
            "[m:invalid] (Evening) invalid: invalid",
            "[m:undated] (Morning) undated: undated",
        ]);
        const card = await spentCard(result, 100);
        expect(card.stable).toBe(
            [
                "These records are authoritative for the past, and the scene for the present; recent messages win over both.",
                "",
                "Recent events:",
                "[m:flow:invalid] 2 turns ago: invalid",
                "[m:flow:undated] 2 turns ago: undated",
            ].join("\n"),
        );
    });
});

describe("bounded memory embeddings", () => {
    function selection(host: MemorySelectionInput["host"], messages: Message[]): MemorySelectionInput {
        const chats: OpenAIChat[] = messages.map(({ chatId, role, data }) => ({
            role: role === "char" ? "assistant" : "user",
            content: data,
            memo: chatId,
        }));
        return {
            host: { ...host, db: { ...host.db, maxResponse: 0 } },
            settings: createHypaV3Preset("Retrieval", {
                budgetMode: "tokens",
                memoryBudgetTokens: 10000,
                structured: settings({
                    windowTurns: 1,
                    laneTargets: { flow: 0, pages: 1000, events: 1000, evidence: 0, threads: 0 },
                }),
            }).settings,
            tokenizer: { tokenizeChat: async ({ content }) => content.length },
            chats,
            historyStart: 0,
            entries: readEntries(chats, messages),
            messages,
            currentTokens: chats.reduce((sum, { content }) => sum + content.length, 0),
            maxContextTokens: 100000,
            continueMessageId: undefined,
            tooMuchToken: "TOO_MUCH_TOKEN",
        };
    }

    it("admits a source excerpt through its full flow event without duplicating or excluding the event", async () => {
        const h = harness();
        const messages: Message[] = [
            { chatId: "source", role: "char", data: "The bronze key is on the desk." },
            { chatId: "recent", role: "char", data: "Ada waits at the gate." },
            { chatId: "query", role: "user", data: "Where is the bronze key?" },
        ];
        const request = selection(h.host, messages);
        request.settings.structured = settings({
            windowTurns: 1,
            flowEvents: 0,
            laneTargets: { flow: 1000, pages: 0, events: 1000, evidence: 1000, threads: 0 },
        });
        const records = {
            events: [
                event("key", [], {
                    summary: "Ada put the bronze key on the desk.",
                    sources: [{ messageId: "source", index: 0, hash: messageSourceHash(messages[0]) }],
                }),
            ],
            pages: [],
            threads: [],
            stage: [],
        };
        const retrieved = await retrieveLanes(
            h.host,
            input({
                ...records,
                entries: request.entries,
                window: { start: 1, dropped: new Set([0]) },
                settings: request.settings.structured,
            }),
        );
        expect(retrieved.eventsOpen).toBe(true);
        expect(items(retrieved, "events").map(({ id }) => id)).toEqual(["key"]);
        expect(items(retrieved, "evidence")).toEqual([
            expect.objectContaining({ id: "source", reason: "eventSource", requires: "events:key" }),
        ]);
        const card = await spentCard(retrieved, 100);
        expect(card.items.map(({ lane, id, reason }) => [lane, id, reason])).toEqual([
            ["flow", "key", "timeline"],
            ["evidence", "source", "eventSource"],
        ]);
        expect(card.volatile).toContain('[m:source] character: "The bronze key is on the desk."');
        const selected = await selectMemory(request, records);
        expect(selected.type).toBe("selected");
        if (selected.type !== "selected") throw new Error(JSON.stringify(selected));
        expect(selected.items.map(({ lane, id, reason }) => [lane, id, reason])).toEqual([
            ["flow", "key", "timeline"],
            ["evidence", "source", "eventSource"],
        ]);
        expect(selected.excluded).toEqual([]);
    });

    it("shares one job's bounded record embeddings across repeated selections of a cold 1,000-event chat", async () => {
        const h = harness();
        const messages: Message[] = Array.from({ length: 1000 }, (_, index) => ({
            chatId: `old-${index}`,
            role: "char",
            data: `Original passage ${index}`,
        }));
        const events = messages.map((message, index) =>
            event(`event-${index}`, [], {
                summary: `Summary ${index}`,
                keyLines: [
                    { speaker: "Ada", text: `Quote ${index}` },
                    { speaker: "Ada", text: `Summary ${index}` },
                ],
                sources: [{ messageId: message.chatId!, index, hash: messageSourceHash(message) }],
            }),
        );
        const pages = [page("Archive"), page("Harbor")];
        const recordTexts = new Set([
            ...events.flatMap((_, index) => [`Summary ${index}`, `Quote ${index}`]),
            "Archive: currentState\nArchive state",
            "Harbor: currentState\nHarbor state",
        ]);
        const queries = ["Continue the journey.", "Ready to depart.", "Open the gate."];
        messages.push(
            ...queries.map((data, index): Message => ({
                chatId: `recent-${index}`,
                role: index === 1 ? "char" : "user",
                data,
            })),
        );
        const job = {};
        shareRecordEmbeddingAllowance(h.host.embeddings, job);
        const request = selection(h.host, messages);
        const records = { events, pages, threads: [], stage: [] };
        const first = await selectMemory(request, records);
        expect(first.type).toBe("selected");
        if (first.type !== "selected") throw new Error(JSON.stringify(first));
        const submitted = h.calls.flat();
        const foreground = submitted.filter((text) => recordTexts.has(text));
        expect(foreground.length).toBeGreaterThan(0);
        expect(foreground.length).toBeLessThanOrEqual(RETRIEVAL_LIMITS.recordTexts);
        expect(new Set(foreground).size).toBe(foreground.length);
        expect(submitted.filter((text) => !recordTexts.has(text))).toEqual(queries);
        expect(first.deferredRecordTexts).toBe(recordTexts.size - foreground.length);
        expect(first.lanesStage).not.toBe("similarityFailed");

        // Another selection round gets a fresh environment but belongs to the same send job.
        const nextHost = { ...request.host, embeddings: { ...request.host.embeddings } };
        shareRecordEmbeddingAllowance(nextHost.embeddings, job);
        const beforeRepeat = h.calls.length;
        const second = await selectMemory({ ...request, host: nextHost }, records);
        expect(second.type).toBe("selected");
        if (second.type !== "selected") throw new Error(JSON.stringify(second));
        expect(
            h.calls
                .slice(beforeRepeat)
                .flat()
                .filter((text) => queries.includes(text)),
        ).toEqual([]);
        const allForeground = h.calls.flat().filter((text) => recordTexts.has(text));
        expect(allForeground.length).toBeLessThanOrEqual(RETRIEVAL_LIMITS.recordTexts);
        expect(new Set(allForeground).size).toBe(allForeground.length);
        expect(second.deferredRecordTexts).toBe(recordTexts.size - allForeground.length);
    });

    it("scores cached old events and pages beyond the foreground record allowance", async () => {
        const query = "Continue.";
        const h = harness((text) => {
            if (text === query || text === "The hidden signal" || text === "Page 0: Clue\nOld beacon") return [1, 0];
            if (text === "Summary 1") return [0.8, 0.6];
            return [0, 1];
        });
        const events = Array.from({ length: 101 }, (_, index) =>
            event(`event-${index}`, [`old-${index}`], {
                summary: `Summary ${index}`,
                keyLines: index === 0 ? [{ speaker: "Ada", text: "The hidden signal" }] : [],
            }),
        );
        const pages = Array.from({ length: 101 }, (_, index) =>
            page(`page-${index}`, {
                type: "note",
                title: `Page ${index}`,
                sections: [section("Clue", index === 0 ? "Old beacon" : `Noise ${index}`, index)],
            }),
        );
        await new HypaProcesser(h.host.embeddings, h.host.db.hypaModel).addText([
            ...events.map((_, index) => `Summary ${index}`),
            "The hidden signal",
            ...pages.map((_, index) => `Page ${index}: Clue\n${index === 0 ? "Old beacon" : `Noise ${index}`}`),
        ]);
        h.calls.length = 0;
        const result = await retrieveLanes(
            h.host,
            input({
                events,
                pages,
                entries: [...events.map((_, index) => entry(`old-${index}`)), entry("query", query, "user")],
                window: { start: events.length, dropped: new Set() },
                settings: settings({ laneTargets: { flow: 0, pages: 1000, events: 1000, evidence: 0, threads: 0 } }),
            }),
        );
        expect(result.similarity).toBe("used");
        expect(result.deferredRecordTexts).toBe(0);
        expect(items(result, "events").map(({ id }) => id)).toEqual(["event-0", "event-1"]);
        expect(items(result, "pages").map(({ id }) => id)).toEqual(["page-0"]);
        expect(h.calls).toEqual([[query]]);
    });

    it("embeds nothing when the smallest memory frame fills the budget", async () => {
        const h = harness();
        const messages: Message[] = [
            { chatId: "old", role: "char", data: "The vault holds a key." },
            { chatId: "query", role: "user", data: "Remember the key?" },
        ];
        const request = selection(h.host, messages);
        request.settings.memoryBudgetTokens = 2;
        request.settings.structured.laneTargets.evidence = 1000;
        // The stable header and optional part each cost one token, leaving no room for a record.
        request.tokenizer = { tokenizeChat: async () => 1 };
        request.currentTokens = messages.length;
        const result = await selectMemory(request, {
            events: [
                event("memory", [], {
                    sources: [{ messageId: "old", index: 0, hash: messageSourceHash(messages[0]) }],
                }),
            ],
            pages: [page("Archive")],
            threads: [],
            stage: [],
        });
        expect(result).toMatchObject({ type: "selected", budget: { maximum: 2 }, items: [] });
        expect(h.calls).toEqual([]);
    });

    it("caches queries separately from identical and namespace-like document texts", async () => {
        const query = "Continue.";
        let warmingDocuments = true;
        const h = harness((text) => (!warmingDocuments || text === "A hidden signal" ? [1, 0] : [0, 1]));
        const documents = [query, `structured-query-v2:${query}`, "A hidden signal"];
        await new HypaProcesser(h.host.embeddings, h.host.db.hypaModel).addText(documents);
        warmingDocuments = false;
        h.calls.length = 0;
        const request = input({
            events: documents.map((summary, index) => event(`event-${index}`, ["old"], { summary })),
            entries: [entry("old"), entry("query", query, "user")],
        });
        const first = await retrieveLanes(h.host, request);
        expect(items(first, "events").map(({ id }) => id)).toEqual(["event-2"]);
        expect(h.calls).toEqual([[query]]);
        const second = await retrieveLanes(h.host, request);
        expect(items(second, "events")).toEqual(items(first, "events"));
        expect(h.calls).toEqual([[query]]);
    });
});

describe("selectMemory evidence from trimmed history", () => {
    const answer = "The bronze key code is 4712.";
    const question = "What is the bronze key code?";
    const longAnswer = `${answer}\n\n`.padEnd(1800, "x");
    const tail: Message[] = [
        { chatId: "recent-user", role: "user", data: "Continue." },
        { chatId: "recent-reply", role: "char", data: "Ready." },
        { chatId: "question", role: "user", data: question },
    ];
    const records = { events: [], threads: [], pages: [], stage: [] };
    const scene = page("scene", { type: "scene", sections: [section("currentState", "At the vault.")] });

    function selectionInput(messages: Message[], fields: Partial<MemorySelectionInput> = {}): MemorySelectionInput {
        const { host } = harness();
        const chats: OpenAIChat[] = messages.map(({ chatId, role, data }) => ({
            role: role === "char" ? "assistant" : "user",
            content: data,
            memo: chatId,
        }));
        return {
            host: { ...host, db: { ...host.db, maxResponse: 0 } },
            settings: createHypaV3Preset("Evidence", {
                budgetMode: "tokens",
                memoryBudgetTokens: 1000,
                structured: settings({
                    windowTurns: 1,
                    laneTargets: { flow: 0, pages: 0, events: 0, evidence: 1000, threads: 0 },
                }),
            }).settings,
            tokenizer: { tokenizeChat: async ({ content }) => content.length },
            chats,
            historyStart: 0,
            entries: readEntries(chats, messages),
            messages,
            currentTokens: chats.reduce((sum, { content }) => sum + content.length, 0),
            maxContextTokens: 2000,
            continueMessageId: undefined,
            tooMuchToken: "TOO_MUCH_TOKEN",
            ...fields,
        };
    }

    it.each([
        { kind: "an active event with a valid anchor", status: "active", anchored: true, covers: true },
        { kind: "an event with an unanchored source", status: "active", anchored: false, covers: false },
        { kind: "a retracted event", status: "retracted", anchored: true, covers: false },
    ] as const)("selects memory with a null source in $kind", async ({ status, anchored, covers }) => {
        const old: Message = { chatId: "old", role: "char", data: "The gate is open." };
        const source = anchored ? { messageId: "old", index: 0, hash: messageSourceHash(old) } : { messageId: "old" };
        const sources = [null, source];
        const stored = event("saved", [], { status, sources: sources as unknown as MemoryEvent["sources"] });
        const request = selectionInput([old, ...tail]);

        const result = await selectMemory(request, { ...records, events: [stored] });

        expect(result.type).toBe("selected");
        if (result.type !== "selected") throw new Error(JSON.stringify(result));
        expect(result.chats.some(({ memo }) => memo === old.chatId)).toBe(!covers);
        expect(stored.sources).toEqual([null, source]);
    });

    it("subtracts a covered greeting from the send token count without counting it as a trim gap", async () => {
        const greeting = { fmIndex: -1, hash: "recorded greeting" };
        const request = selectionInput([{ chatId: "old", role: "char", data: "Old reply" }, ...tail]);
        const opening: OpenAIChat = { role: "assistant", content: "A greeting with exactly thirty!" };
        request.chats = [opening, ...request.chats];
        request.entries = readEntries(request.chats, request.messages, greeting);
        request.currentTokens += opening.content.length;
        request.settings.structured = settings({
            laneSplit: "manual",
            windowTurns: 1,
            laneTargets: { flow: 0, pages: 0, events: 0, evidence: 0, threads: 0 },
        });
        const result = await selectMemory(request, { ...records, events: [event("opening", [], { greeting })] });
        expect(result.type).toBe("selected");
        if (result.type !== "selected") throw new Error(JSON.stringify(result));
        expect(result.chats).toEqual(request.chats.slice(1));
        expect(result.currentTokens).toBe("Old reply".length + "Continue.".length + "Ready.".length + question.length);
        expect(result.gapTokens).toBe(0);
    });

    it("counts an uncovered greeting trimmed for context as a gap", async () => {
        const request = selectionInput([{ chatId: "old", role: "char", data: "Old reply" }, ...tail]);
        const opening: OpenAIChat = { role: "assistant", content: "Unrecorded greeting" };
        request.chats = [opening, ...request.chats];
        request.entries = readEntries(request.chats, request.messages, { fmIndex: -1, hash: "unrecorded" });
        request.currentTokens += opening.content.length;
        request.maxContextTokens = request.currentTokens - opening.content.length;
        request.settings.structured = settings({
            laneSplit: "manual",
            windowTurns: 1,
            laneTargets: { flow: 0, pages: 0, events: 0, evidence: 0, threads: 0 },
        });
        const result = await selectMemory(request, records);
        expect(result.type).toBe("selected");
        if (result.type !== "selected") throw new Error(JSON.stringify(result));
        expect(result.chats).toEqual(request.chats.slice(1));
        expect(result.gapTokens).toBe("Unrecorded greeting".length);
        expect(result.coverage).toBe("gap");
    });

    it("excerpts an unrecorded answer trimmed by raw history pressure and counts every removed entry in the gap", async () => {
        const request = selectionInput([
            { chatId: "answer", role: "char", data: longAnswer },
            { chatId: "older-reply", role: "char", data: "x".repeat(1900) },
            ...tail,
        ]);
        expect(request.currentTokens).toBeGreaterThan(request.maxContextTokens);

        const result = await selectMemory(request, records);
        expect(result.type).toBe("selected");
        if (result.type !== "selected") throw new Error(JSON.stringify(result));
        expect(result.items.filter(({ lane }) => lane === "evidence")).toEqual([
            expect.objectContaining({ id: "answer" }),
        ]);
        expect(result.chats.filter(({ memo }) => memo !== "supaMemory")).toEqual(request.chats.slice(2));
        expect(result.volatile?.content).toContain(`[m:answer] character: "${answer}"`);
        // The excerpt's card also displaces the 1900-character reply. Both raw entries count as a gap.
        expect(result.gapTokens).toBe(longAnswer.length + 1900);
        expect(result.coverage).toBe("gap");
    });

    it("excerpts an unrecorded answer only when a required scene page displaces otherwise fitting raw history", async () => {
        const request = selectionInput([{ chatId: "answer", role: "char", data: longAnswer }, ...tail]);
        expect(request.currentTokens).toBeLessThan(request.maxContextTokens);

        const withoutPage = await selectMemory(request, records);
        expect(withoutPage).toMatchObject({
            type: "selected",
            chats: request.chats,
            items: [],
            gapTokens: 0,
            coverage: "covered",
        });

        const result = await selectMemory(request, { ...records, pages: [scene] });
        expect(result.type).toBe("selected");
        if (result.type !== "selected") throw new Error(JSON.stringify(result));
        expect(result.chats.filter(({ memo }) => memo !== "supaMemory")).toEqual(request.chats.slice(1));
        expect(result.items).toContainEqual(expect.objectContaining({ id: "scene", lane: "required" }));
        expect(result.items.filter(({ lane }) => lane === "evidence")).toEqual([
            expect.objectContaining({ id: "answer" }),
        ]);
        expect(result.volatile?.content).toContain(`[m:answer] character: "${answer}"`);
        expect(result.gapTokens).toBe(longAnswer.length);
        expect(result.coverage).toBe("gap");
    });

    it("retains the story anchor when trimming history rebuilds the card with evidence", async () => {
        const request = selectionInput([{ chatId: "answer", role: "char", data: longAnswer }, ...tail]);
        const result = await selectMemory(request, {
            ...records,
            pages: [scene],
            events: [
                event("current", ["recent-reply"], {
                    storyTime: { text: "Today", date: { year: 2025, month: 4, day: 3 } },
                    sources: [{ messageId: "recent-reply", index: 2, hash: messageSourceHash(tail[1]) }],
                }),
            ],
        });
        expect(result.type).toBe("selected");
        if (result.type !== "selected") throw new Error(JSON.stringify(result));
        expect(result.items).toContainEqual(expect.objectContaining({ id: "answer", lane: "evidence" }));
        expect(result.volatile?.content).toContain(
            'Story date at the newest record: 2025-04-03. An event\'s "N days ago" counts back from it.',
        );
        expect(result.volatile?.content).toContain(`[m:answer] character: "${answer}"`);
    });

    it("does not excerpt an older answer that stays raw after an earlier entry is trimmed", async () => {
        const request = selectionInput([
            { chatId: "unrelated", role: "char", data: "x".repeat(2500) },
            { chatId: "answer", role: "char", data: answer },
            ...tail,
        ]);

        const result = await selectMemory(request, records);
        expect(result.type).toBe("selected");
        if (result.type !== "selected") throw new Error(JSON.stringify(result));
        expect(result.chats).toEqual(request.chats.slice(1));
        expect(result.items.filter(({ lane }) => lane === "evidence")).toEqual([]);
        expect(result.gapTokens).toBe(2500);
        expect(result.coverage).toBe("gap");
    });

    it.each(["raw window", "pinned continue target"] as const)(
        "keeps an answer in the %s raw and unexcerpted under pressure",
        async (protection) => {
            const protectedAnswer: Message = {
                chatId: "protected-answer",
                role: "char",
                data: `${answer}\n\n`.padEnd(1850, "x"),
            };
            const older: Message[] = [
                { chatId: "old-key", role: "char", data: "The bronze key is on the desk.\n\n".padEnd(1800, "x") },
                { chatId: "older-reply", role: "char", data: "Earlier." },
            ];
            // Tight context exercises protection during card growth; more room would allow a duplicate excerpt.
            for (const maxContextTokens of [2000, 2400]) {
                const request = selectionInput(
                    protection === "raw window"
                        ? [...older, tail[0], protectedAnswer, tail[2]]
                        : [protectedAnswer, ...older, ...tail],
                    {
                        maxContextTokens,
                        continueMessageId: protection === "pinned continue target" ? "protected-answer" : undefined,
                    },
                );
                expect(request.currentTokens).toBeGreaterThan(request.maxContextTokens);

                const result = await selectMemory(request, records);
                expect(result.type).toBe("selected");
                if (result.type !== "selected") throw new Error(JSON.stringify(result));
                expect(result.chats.map(({ memo }) => memo)).toContain("protected-answer");
                expect(result.chats.find(({ memo }) => memo === "protected-answer")?.content).toBe(
                    protectedAnswer.data,
                );
                expect(result.chats.some(({ memo }) => memo === "old-key")).toBe(false);
                expect(result.items.some(({ lane, id }) => lane === "evidence" && id === "protected-answer")).toBe(
                    false,
                );
                expect(result.coverage).toBe("gap");
            }
        },
    );

    it("keeps the first card when an excerpt would overflow an otherwise fitting send", async () => {
        const messages: Message[] = [
            { chatId: "answer", role: "char", data: longAnswer },
            tail[0],
            { ...tail[1], data: "x".repeat(1733) },
            tail[2],
        ];
        const withScene = { ...records, pages: [scene] };
        const request = selectionInput(messages);
        const evidenceOff = structuredClone(request.settings);
        evidenceOff.structured!.laneTargets.evidence = 0;
        const first = await selectMemory({ ...request, settings: evidenceOff }, withScene);
        expect(first.type).toBe("selected");
        if (first.type !== "selected") throw new Error(JSON.stringify(first));
        expect(first.items).toEqual([expect.objectContaining({ id: "scene", lane: "required" })]);

        // With more room in the protected tail, this same answer fits in the evidence lane.
        const room = await selectMemory(
            selectionInput(
                messages.map((message) =>
                    message.chatId === "recent-reply" ? { ...message, data: "x".repeat(1500) } : message,
                ),
            ),
            withScene,
        );
        expect(room.type).toBe("selected");
        if (room.type !== "selected") throw new Error(JSON.stringify(room));
        expect(room.items).toContainEqual(expect.objectContaining({ id: "answer", lane: "evidence" }));
        expect(room.volatile?.content).toContain(`[m:answer] character: "${answer}"`);

        const result = await selectMemory(request, withScene);
        expect(result.type).toBe("selected");
        if (result.type !== "selected") throw new Error(JSON.stringify(result));
        expect(result.items).toEqual(first.items);
        expect(result.chats).toEqual(first.chats);
        expect(result.volatile).toEqual(first.volatile);
        expect(result.currentTokens).toBeLessThanOrEqual(request.maxContextTokens);
        expect(result.gapTokens).toBe(longAnswer.length);
        expect(result.coverage).toBe("gap");
    });
});

describe("structured memory retrieval", () => {
    it("skips unreadable event fields in coverage, recording, warming and retrieval while keeping legacy fields optional", async () => {
        const h = harness();
        const malformed: MemoryEvent[] = [];
        for (const field of ["summary", "knowledge", "sources", "keyLines", "participants"]) {
            for (const [variant, value] of Object.entries({ missing: undefined, null: null, object: {}, scalar: 7 })) {
                if (value === undefined && (field === "keyLines" || field === "participants")) continue;
                malformed.push({ ...event(`${field}-${variant}`), [field]: value });
            }
        }
        const before = structuredClone(malformed);
        expect([...coveredMessages(malformed).messages]).toEqual([]);
        expect([...recordedMessages(malformed).messages]).toEqual([]);
        expect(recordVectorTexts({ events: malformed, pages: [] }, { events: true, pages: true })).toEqual({
            events: [],
            pages: [],
        });
        const retrieved = await retrieveLanes(h.host, input({ events: malformed }));
        expect(retrieved.lanes.flatMap(({ items }) => items)).toEqual([]);
        expect(h.calls).toEqual([]);
        expect(malformed).toEqual(before);

        const legacy: Partial<MemoryEvent> = event("legacy", ["legacy-source"]);
        delete legacy.keyLines;
        delete legacy.participants;
        delete legacy.storyTime;
        const readable = [
            legacy as MemoryEvent,
            event("stale", ["stale-source"], { status: "stale" }),
            event("retracted", ["retracted-source"], { status: "retracted" }),
        ];
        expect([...coveredMessages(readable).messages]).toEqual(["legacy-source"]);
        expect([...recordedMessages(readable).messages]).toEqual(["legacy-source", "stale-source", "retracted-source"]);
        expect(recordVectorTexts({ events: readable, pages: [] }, { events: true, pages: true })).toEqual({
            events: ["legacy"],
            pages: [],
        });
        const valid = await retrieveLanes(
            h.host,
            input({
                events: readable,
                entries: [entry("legacy-source"), entry("query", "Continue.", "user"), entry("reply")],
            }),
        );
        expect(items(valid, "events").map(({ id }) => id)).toEqual(["legacy"]);
    });

    it("uses input lane targets even when stored counts disagree, keeping the required cap separate", async () => {
        const h = harness();
        const targets = { flow: 400, pages: 300, events: 150, evidence: 100, threads: 50 };
        const stored = settings({
            laneTargets: { flow: 0, pages: 0, events: 0, evidence: 0, threads: 0 },
            requiredCap: 731,
        });
        const result = await retrieveLanes(h.host, input({ settings: stored, targets }));
        expect(Object.fromEntries(result.lanes.map(({ lane, target }) => [lane, target]))).toEqual({
            required: 731,
            flow: 400,
            pages: 300,
            events: 150,
            evidence: 100,
            threads: 50,
        });
        expect(items(result, "events").map(({ id }) => id)).toEqual(["memory"]);

        const disabled = await retrieveLanes(
            h.host,
            input({
                settings: { ...stored, laneTargets: targets },
                targets: { ...targets, events: 0 },
            }),
        );
        expect(disabled.lanes.find(({ lane }) => lane === "events")).toMatchObject({ target: 0, items: [] });
    });

    it("offers raw-window events only as titles and key lines only on the newest eligible full candidates", async () => {
        const h = harness();
        const entries = [
            entry("old"),
            entry("middle"),
            entry("newest"),
            entry("blank", " \n"),
            entry("raw-user", "Continue.", "user"),
            entry("raw-reply"),
        ];
        const events = ["middle", "raw", "old", "newest"].map((id) =>
            event(id, id === "raw" ? ["raw-user", "raw-reply"] : [id], {
                summary: `${id} summary`,
                keyLines: [{ speaker: "Ada", text: `${id} quote` }],
            }),
        );
        const common = { events, entries, window: { start: 4, dropped: new Set([0, 1, 2]) } };
        for (const flowKeyLineEvents of [2, 0]) {
            const result = await retrieveLanes(
                h.host,
                input({
                    ...common,
                    settings: settings({
                        flowEvents: 1,
                        flowKeyLineEvents,
                        laneTargets: { flow: 1500, pages: 0, events: 0, evidence: 0, threads: 0 },
                    }),
                }),
            );
            const flow = result.lanes.find(({ lane }) => lane === "flow")!;
            expect(flow.flow?.full.map(({ id, line, reason }) => ({ id, line, reason }))).toEqual([
                {
                    id: "newest",
                    reason: "timeline",
                    line:
                        "[m:flow:newest] 2 turns ago: (Morning) newest: newest summary" +
                        (flowKeyLineEvents ? ' "newest quote" (Ada)' : ""),
                },
                {
                    id: "middle",
                    reason: "timeline",
                    line:
                        "[m:flow:middle] 3 turns ago: (Morning) middle: middle summary" +
                        (flowKeyLineEvents ? ' "middle quote" (Ada)' : ""),
                },
                { id: "old", reason: "timeline", line: "[m:flow:old] 4 turns ago: (Morning) old: old summary" },
            ]);
            expect(flow.items[0]).toMatchObject({ id: "raw", reason: "recent", line: "[m:flow:raw] 1 turn ago: raw" });
            const card = await spentCard(result, 100);
            expect(card.items.map(({ id, reason }) => [id, reason])).toEqual([
                ["newest", "timeline"],
                ["middle", "timeline"],
                ["old", "timeline"],
                ["raw", "recent"],
            ]);
            expect(card.stable).not.toMatch(/raw summary|raw quote/);
        }
        const disabled = await retrieveLanes(
            h.host,
            input({
                ...common,
                settings: settings({
                    flowEvents: 1,
                    laneTargets: { flow: 0, pages: 0, events: 0, evidence: 0, threads: 0 },
                }),
            }),
        );
        expect(disabled.lanes.find(({ lane }) => lane === "flow")).toMatchObject({
            target: Number.MAX_SAFE_INTEGER,
            flow: { timeline: false, titles: 1, full: [] },
            items: [expect.objectContaining({ id: "raw", reason: "recent", line: "[m:flow:raw] 1 turn ago: raw" })],
        });
    });

    it("keeps the newest event in the timeline without key lines when earlier events spend the remaining budget", async () => {
        const h = harness();
        const result = await retrieveLanes(
            h.host,
            input({
                entries: [
                    entry("older"),
                    entry("newest"),
                    entry("query", "What happened before?", "user"),
                    entry("reply"),
                ],
                window: { start: 2, dropped: new Set([0, 1]) },
                events: [
                    event("older", ["older"], {
                        title: "Arrival",
                        summary: "Reached the gate.",
                        storyTime: { text: "Dawn" },
                        keyLines: [{ speaker: "Ada", text: "The gate is open." }],
                    }),
                    event("newest", ["newest"], {
                        title: "Promise",
                        summary: "Return tomorrow.",
                        storyTime: { text: "Noon" },
                        keyLines: [{ speaker: "Ben", text: "I will return." }],
                    }),
                ],
                settings: settings({
                    flowEvents: 1,
                    flowKeyLineEvents: 1,
                    laneTargets: { flow: 3, pages: 0, events: 5, evidence: 0, threads: 0 },
                }),
            }),
        );
        const newestPlain = "[m:flow:newest] 2 turns ago: (Noon) Promise: Return tomorrow.";
        const newestKeyed = `${newestPlain} "I will return." (Ben)`;
        const olderFull = "[m:flow:older] 3 turns ago: (Dawn) Arrival: Reached the gate.";
        const olderEvent = '[m:older] (Dawn) Arrival: Reached the gate. "The gate is open." (Ada)';
        const costs = new Map([
            ["[m:flow:newest] 2 turns ago: Promise", 1],
            ["[m:flow:older] 3 turns ago: Arrival", 1],
            [newestPlain, 3],
            [newestKeyed, 9],
            [olderFull, 4],
            ['[m:newest] (Noon) Promise: Return tomorrow. "I will return." (Ben)', 9],
            [olderEvent, 5],
        ]);
        const countedLines: string[] = [];
        const card = await buildMemoryCard(
            {
                tokenizeChat: async ({ content }) => {
                    if (content.startsWith("[m:")) countedLines.push(content);
                    return content.split("\n").reduce((sum, line) => sum + (costs.get(line) ?? 0), 0);
                },
            },
            { maximum: 9, lanes: result.lanes },
        );
        if (card.type !== "card") throw new Error("The required lane refused");
        // Newest plain (3) fills flow's target; older's title (1) and recalled event (5)
        // consume the rest. Its full timeline line has no key lines and needs only one count.
        expect(card.stable).toBe(
            [
                "These records are authoritative for the past, and the scene for the present; recent messages win over both.",
                "",
                "Recent events (oldest first; the last ones may already be in the messages below):",
                "[m:flow:older] 3 turns ago: Arrival",
                newestPlain,
            ].join("\n"),
        );
        expect(card.volatile).toBe(`Earlier events:\n${olderEvent}`);
        expect(card.items.map(({ lane, id, reason, tokens }) => [lane, id, reason, tokens])).toEqual([
            ["flow", "newest", "timeline", 3],
            ["flow", "older", "recent", 1],
            ["events", "older", "similarity", 5],
        ]);
        expect(card.tokens).toBe(9);
        expect(countedLines.toSorted()).toEqual([...costs.keys()].toSorted());
    });

    it("retrieves an event loaded without story time, key lines, or participants", async () => {
        const h = harness();
        // A snapshot's row is checked by its columns, so its record can lack all three.
        const bare: Partial<MemoryEvent> = event("bare", ["bare"], { title: "Arrival", summary: "Reached the gate." });
        delete bare.storyTime;
        delete bare.keyLines;
        delete bare.participants;
        const loaded = bare as MemoryEvent;
        expect(eventVectorTexts(loaded)).toEqual(["Reached the gate."]);
        const result = await retrieveLanes(
            h.host,
            input({
                entries: [entry("bare"), entry("query", "What happened before?", "user"), entry("reply")],
                events: [loaded],
                stage: ["Ada"],
                settings: settings({
                    flowEvents: 1,
                    flowKeyLineEvents: 1,
                    laneTargets: { flow: 1000, pages: 0, events: 1000, evidence: 0, threads: 0 },
                }),
            }),
        );
        expect(result.lanes.find(({ lane }) => lane === "flow")!.flow!.full.map(({ line }) => line)).toEqual([
            "[m:flow:bare] 2 turns ago: Arrival: Reached the gate.",
        ]);
        expect(items(result, "events").map(({ reason, line }) => [reason, line])).toEqual([
            ["similarity", "[m:bare] Arrival: Reached the gate."],
        ]);
    });

    it("includes an auto character with only a matching inventory entry instead of excluding it as not-relevant", async () => {
        const h = harness();
        const result = await retrieveLanes(
            h.host,
            input({
                events: [],
                settings: pageSettings(),
                pages: [
                    page("Ada", {
                        type: "character",
                        contextMode: "auto",
                        sections: [],
                        entries: [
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
                        ],
                    }),
                ],
                entries: [entry("query", "Where is the bronze key?", "user")],
                window: { start: 0, dropped: new Set() },
            }),
        );
        expect(items(result, "pages")).toMatchObject([
            {
                id: "Ada",
                line: "[m:Ada] Ada | inventory: - Bronze key: A bronze key",
                slots: { included: ["inventory"] },
            },
        ]);
        expect(result.excluded).not.toContainEqual({ id: "Ada", kind: "page", lane: "pages", reason: "not-relevant" });
    });

    it("keeps currentState, matches identity and top entries by similarity, and reports text-free slot omissions", async () => {
        const h = harness((text) => {
            const score = text.includes(": inventory - Bronze key:")
                ? 0.5
                : text.includes(": goals - Unlock vault:")
                  ? 0.9
                  : text.includes(": identity\n")
                    ? 0.4
                    : text.includes(": ")
                      ? 0.4
                      : 1;
            return [score, Math.sqrt(1 - score * score)];
        });
        const result = await retrieveLanes(
            h.host,
            input({
                events: [],
                settings: pageSettings(),
                stage: ["Ada"],
                pages: [
                    page("Ada", {
                        type: "character",
                        sections: [
                            section("identity", "A locksmith"),
                            section("currentState", "Waiting at the gate"),
                            section("relationships", "- Rowan: distant\n- Rowan: wary"),
                        ],
                        entries: [
                            {
                                id: "e-inv",
                                slot: "inventory",
                                label: "Bronze key",
                                text: "A bronze key",
                                locked: false,
                                updatedAt: 1,
                                provenance: [],
                                sources: [],
                            },
                            {
                                id: "e-goal",
                                slot: "goals",
                                label: "Unlock vault",
                                text: "Unlock the vault",
                                locked: false,
                                updatedAt: 2,
                                provenance: [],
                                sources: [],
                            },
                            {
                                id: "e-hidden",
                                slot: "openContinuity",
                                label: "Errand",
                                text: "A hidden errand",
                                locked: false,
                                suppressed: true,
                                updatedAt: 3,
                                provenance: [],
                                sources: [],
                            },
                        ],
                    }),
                    page("Rowan"),
                ],
            }),
        );
        const ada = items(result, "pages").find(({ id }) => id === "Ada")!;
        expect(ada.line).toBe(
            "[m:Ada] Ada | currentState: Waiting at the gate | goals: - Unlock vault: Unlock the vault | inventory: - Bronze key: A bronze key",
        );
        expect(ada.slots).toEqual({
            included: ["currentState", "goals", "inventory"],
            omitted: {
                identity: "not-matched",
                condition: "empty",
                abilities: "empty",
                relationships: "filtered",
            },
        });
    });

    it("omits irrelevant character abilities on auto pages and includes them on mention, similarity, or cast link", async () => {
        const ada = (targetPageId?: string) =>
            page("Ada", {
                type: "character",
                sections: [section("currentState", "Waiting at the gate")],
                entries: [
                    {
                        id: "e-ab",
                        slot: "abilities",
                        label: "Frost Step",
                        text: "Blinks across ice within ten paces",
                        ...(targetPageId ? { targetPageId } : {}),
                        locked: false,
                        updatedAt: 1,
                        provenance: [],
                        sources: [],
                    },
                ],
            });

        // Irrelevant with embeddings available -> not-matched; with embeddings disabled -> cold.
        const coldHost = harness((text) => {
            const score = text.includes(": abilities - Frost Step:") ? 0.2 : text.includes(": ") ? 0.2 : 1;
            return [score, Math.sqrt(1 - score * score)];
        });
        const unmatched = await retrieveLanes(
            coldHost.host,
            input({ events: [], settings: pageSettings(), stage: ["Ada"], pages: [ada()] }),
        );
        expect(items(unmatched, "pages").find(({ id }) => id === "Ada")?.slots).toMatchObject({
            included: ["currentState"],
            omitted: { abilities: "not-matched" },
        });

        const disabled = await retrieveLanes(
            coldHost.host,
            input({ events: [], settings: pageSettings(), stage: ["Ada"], pages: [ada()] }),
            { embeddings: false },
        );
        expect(items(disabled, "pages").find(({ id }) => id === "Ada")?.slots).toMatchObject({
            included: ["currentState"],
            omitted: { abilities: "cold" },
        });

        // Included when the ability's label is mentioned (even without embeddings).
        const mentioned = await retrieveLanes(
            coldHost.host,
            input({
                events: [],
                settings: pageSettings(),
                stage: ["Ada"],
                entries: [{ messageId: "m1", role: "user", text: "Ada prepares Frost Step." }],
                pages: [ada()],
            }),
            { embeddings: false },
        );
        const mentionedAda = items(mentioned, "pages").find(({ id }) => id === "Ada")!;
        expect(mentionedAda.line).toContain("abilities: - Frost Step: Blinks across ice within ten paces");
        expect(mentionedAda.slots?.included).toContain("abilities");

        // Included when matched by similarity.
        const matchedHost = harness((text) => {
            const score = text.includes(": abilities - Frost Step:") ? 0.9 : text.includes(": ") ? 0.2 : 1;
            return [score, Math.sqrt(1 - score * score)];
        });
        const similar = await retrieveLanes(
            matchedHost.host,
            input({ events: [], settings: pageSettings(), stage: ["Ada"], pages: [ada()] }),
        );
        expect(items(similar, "pages").find(({ id }) => id === "Ada")?.slots?.included).toContain("abilities");

        // Included when linked to a page on stage.
        const linked = await retrieveLanes(
            coldHost.host,
            input({
                events: [],
                settings: pageSettings(),
                stage: ["Ada", "Aether"],
                pages: [ada("Aether"), page("Aether", { type: "concept", sections: [section("overview", "Law")] })],
            }),
            { embeddings: false },
        );
        expect(items(linked, "pages").find(({ id }) => id === "Ada")?.slots?.included).toContain("abilities");
    });

    it("ignores legacy stored character knowledge sections while matching note custom knowledge headings", async () => {
        const h = harness();
        const result = await retrieveLanes(
            h.host,
            input({
                events: [],
                settings: pageSettings(),
                pages: [
                    page("Ada", {
                        type: "character",
                        sections: [
                            section("currentState", "At the gate"),
                            section("knowledge", "The vault opens at dawn"),
                        ],
                    }),
                    page("Harbor", { type: "note", sections: [section("knowledge", "The vault opens at dawn")] }),
                ],
            }),
        );
        expect(items(result, "pages").find(({ id }) => id === "Ada")).toMatchObject({
            id: "Ada",
            line: "[m:Ada] Ada | currentState: At the gate",
            slots: { included: ["currentState"] },
        });
        expect(items(result, "pages").find(({ id }) => id === "Harbor")).toMatchObject({
            id: "Harbor",
            line: "[m:Harbor] Harbor | knowledge: The vault opens at dawn",
        });
    });

    it.each(["disabled", "failed", "unwarmed"] as const)(
        "marks an extra slot cold with %s embeddings without including it",
        async (mode) => {
            const h = harness();
            if (mode === "unwarmed") {
                shareRecordEmbeddingAllowance(h.host.embeddings, {});
                await retrieveLanes(
                    h.host,
                    input({ events: Array.from({ length: 100 }, (_, i) => event(`warm-${i}`)) }),
                );
            }
            if (mode === "failed") h.control.error = new Error("Embedding unavailable");
            const result = await retrieveLanes(
                h.host,
                input({
                    events: [],
                    settings: pageSettings(),
                    stage: ["Ada"],
                    pages: [
                        page("Ada", {
                            type: "character",
                            sections: [section("currentState", "Waiting at the gate")],
                            entries: [
                                {
                                    id: "e-inv",
                                    slot: "inventory",
                                    label: "Bronze key",
                                    text: "A bronze key",
                                    locked: false,
                                    updatedAt: 1,
                                    provenance: [],
                                    sources: [],
                                },
                            ],
                        }),
                    ],
                }),
                { embeddings: mode !== "disabled" },
            );
            expect(items(result, "pages")).toMatchObject([
                {
                    id: "Ada",
                    line: "[m:Ada] Ada | currentState: Waiting at the gate",
                    slots: { included: ["currentState"], omitted: { inventory: "cold" } },
                },
            ]);
        },
    );

    it("reports included, empty and filtered slots for always characters while leaving suppressed slots out", async () => {
        const { host } = harness();
        const result = await retrieveLanes(
            host,
            input({
                events: [],
                settings: pageSettings(),
                pages: [
                    page("Ada", {
                        type: "character",
                        contextMode: "always",
                        sections: [
                            section("currentState", "Waiting at the gate"),
                            section("relationships", "- Rowan: distant\n- Rowan: wary"),
                            { ...section("knowledge", "A hidden code"), suppressed: true },
                        ],
                        entries: [
                            {
                                id: "e-inv",
                                slot: "inventory",
                                label: "Bronze key",
                                text: "A bronze key",
                                locked: false,
                                updatedAt: 1,
                                provenance: [],
                                sources: [],
                            },
                            {
                                id: "e-cond",
                                slot: "condition",
                                label: "Status",
                                text: "   ",
                                locked: false,
                                updatedAt: 1,
                                provenance: [],
                                sources: [],
                            },
                        ],
                    }),
                    page("Rowan"),
                ],
            }),
            { embeddings: false },
        );
        expect(items(result, "required")).toMatchObject([
            {
                id: "Ada",
                line: "[m:Ada] Ada | currentState: Waiting at the gate | inventory: - Bronze key: A bronze key",
            },
        ]);
        expect(items(result, "required")[0].slots).toEqual({
            included: ["currentState", "inventory"],
            omitted: {
                identity: "empty",
                condition: "empty",
                abilities: "empty",
                relationships: "filtered",
                goals: "empty",
                openContinuity: "empty",
            },
        });
    });

    it("keeps scene attendance and every required section stable while filtering character sections in related pages", async () => {
        const h = harness((text) => (text.includes(": ") ? [0, 1] : [1, 0]));
        const result = await retrieveLanes(
            h.host,
            input({
                events: [],
                stage: ["Ada", "Archive"],
                settings: pageSettings(),
                pages: [
                    page("scene", { type: "scene", participants: ["Ada", "Archive"], sections: [] }),
                    page("Charter", {
                        type: "character",
                        contextMode: "always",
                        sections: [
                            section("identity", "The complete charter"),
                            section("currentState", "Still binding"),
                            { ...section("identity", "Suppressed charter"), suppressed: true },
                        ],
                    }),
                    page("Ada", {
                        type: "character",
                        sections: [
                            section("identity", "Never offered biography"),
                            section("currentState", "Waiting at the gate"),
                            section("relationships", "Trusts Ben"),
                            { ...section("currentState", "Suppressed state"), suppressed: true },
                        ],
                        entries: [
                            {
                                id: "e-hp",
                                slot: "condition",
                                label: "HP",
                                text: "65/100",
                                locked: false,
                                updatedAt: 1,
                                provenance: [],
                                sources: [],
                            },
                            {
                                id: "e-goal",
                                slot: "goals",
                                label: "Hidden goal",
                                text: "Never offered goal",
                                locked: false,
                                updatedAt: 1,
                                provenance: [],
                                sources: [],
                            },
                        ],
                    }),
                    page("Archive", {
                        type: "note",
                        sections: [section("History", "Every old volume"), section("Access", "Open at dawn")],
                    }),
                ],
            }),
        );
        expect(items(result, "required").map(({ id }) => id)).toEqual(["scene", "Charter"]);
        expect(items(result, "required")[0].line).toBe("[m:scene] scene | present: Ada, Archive");
        const card = await spentCard(result, 10000);
        expect(card.stable).toContain("identity: The complete charter | currentState: Still binding");
        expect(card.stable).toContain("[m:scene]");
        expect(card.volatile).toContain(
            "[m:Ada] Ada | currentState: Waiting at the gate | relationships: Trusts Ben | condition: - HP: 65/100",
        );
        expect(card.volatile).toContain("History: Every old volume | Access: Open at dawn");
        expect(card.volatile).not.toMatch(/\[m:scene\]|\[m:Charter\]/);
        expect(card.stable + card.volatile).not.toMatch(
            /Never offered biography|Never offered goal|Suppressed state|Suppressed charter/,
        );
    });

    it("ranks participant, recent name or alias, one-hop and independent semantic page matches in that order", async () => {
        const h = harness((text) =>
            text === "Continue." || text.includes("semantic beacon")
                ? [1, 0]
                : text.includes("weak beacon")
                  ? [3, 4]
                  : [0, 1],
        );
        const result = await retrieveLanes(
            h.host,
            input({
                events: [],
                stage: ["Ada"],
                settings: pageSettings(),
                entries: [
                    entry("old", "Expired"),
                    ...Array.from({ length: 8 }, (_, i) =>
                        entry(
                            `recent-${i}`,
                            i === 0
                                ? "BLUE BIRD visits the OldTower and Charter. {{// Ghost }} {{comment: Phantom}}"
                                : "Continue.",
                            "user",
                        ),
                    ),
                ],
                window: { start: 1, dropped: new Set([0]) },
                pages: [
                    page("Semantic", {
                        type: "note",
                        sections: [section("Clue", "semantic beacon", 999)],
                        links: ["SemanticChild"],
                    }),
                    page("OldTower", { type: "note", sections: [section("State", "weak beacon", 10)] }),
                    page("Bird", {
                        type: "note",
                        aliases: ["Blue Bird"],
                        sections: [section("State", "semantic beacon", 10)],
                    }),
                    page("Recent", {
                        type: "note",
                        aliases: ["blue bird"],
                        sections: [section("History", "old section", 1), section("State", "plain", 11)],
                    }),
                    page("Ada", { links: ["Bridge"] }),
                    page("Bridge", { links: ["SecondHop"] }),
                    page("SecondHop"),
                    page("SemanticChild"),
                    page("Expired"),
                    page("Ghost"),
                    page("Phantom"),
                    page("Charter", { contextMode: "always", links: ["Annex"] }),
                    page("Annex"),
                ],
            }),
        );
        expect(items(result, "pages").map(({ id, reason }) => [id, reason])).toEqual([
            ["Ada", "onStage"],
            ["Recent", "named"],
            ["Bird", "named"],
            ["OldTower", "named"],
            ["Annex", "linked"],
            ["Bridge", "linked"],
            ["Semantic", "similarity"],
        ]);
        expect(items(result, "required").map(({ id }) => id)).toEqual(["Charter"]);
        expect(h.calls.flat()).toContain("Semantic: Clue\nsemantic beacon");
        expect(result.excluded).toEqual(
            expect.arrayContaining(
                ["SecondHop", "SemanticChild", "Expired", "Ghost", "Phantom"].map((id) => ({
                    id,
                    kind: "page",
                    lane: "pages",
                    reason: "not-relevant",
                })),
            ),
        );
    });

    it("turns off the pages lane at target zero without embedding its sections or query", async () => {
        const h = harness();
        const result = await retrieveLanes(
            h.host,
            input({
                events: [],
                stage: ["Ada"],
                pages: [page("scene", { type: "scene", participants: ["Ada"] }), page("Ada")],
                settings: settings({ laneTargets: { flow: 0, pages: 0, events: 0, evidence: 0, threads: 0 } }),
            }),
        );
        expect(items(result, "pages")).toEqual([]);
        expect(h.calls).toEqual([]);
        expect(items(result, "required").map(({ id }) => id)).toEqual(["scene"]);
    });

    it("keeps participant, name and link page matches when the embedding provider fails", async () => {
        const h = harness();
        h.control.error = new Error("Embedding unavailable");
        const result = await retrieveLanes(
            h.host,
            input({
                events: [],
                stage: ["Ada"],
                settings: pageSettings(),
                entries: [entry("query", "Visit Ben", "user")],
                window: { start: 0, dropped: new Set() },
                pages: [page("Ada", { links: ["Bridge"] }), page("Ben"), page("Bridge"), page("Unrelated")],
            }),
        );
        expect(result.similarity).toBe("failed");
        expect(items(result, "pages").map(({ id, reason }) => [id, reason])).toEqual([
            ["Ada", "onStage"],
            ["Ben", "named"],
            ["Bridge", "linked"],
        ]);
        const card = await spentCard(result, 10000);
        expect(card.volatile).toContain("[m:Bridge]");
        expect(card.volatile).not.toContain("[m:Unrelated]");
    });

    it("shows on-stage active unsuppressed facts with stance and private holders", async () => {
        const h = harness((text) => (text.includes(": ") ? [0, 1] : [1, 0]));
        const result = await retrieveLanes(
            h.host,
            input({
                stage: ["Ada", "Ben"],
                settings: pageSettings(),
                pages: [page("Ada", { type: "character" }), page("Ben", { type: "character" }), page("Offstage")],
                events: [event("stale", ["old"], { status: "stale", knowledge: [fact("Ada", "Stale claim")] })],
                facts: [
                    memoryFact("f-gate", "The gate opens", [{ pageId: "Ada", stance: "knows" }]),
                    memoryFact(
                        "f-key",
                        "The key is copper",
                        [
                            { pageId: "Ada", stance: "believes" },
                            { pageId: "Ben", stance: "knows" },
                        ],
                        { visibility: "secret" },
                    ),
                    memoryFact("f-rain", "Rain is coming", [{ pageId: "Ben", stance: "knows" }]),
                    memoryFact("f-offstage", "Unseen common fact", [{ pageId: "Offstage", stance: "knows" }]),
                    memoryFact("f-suppressed", "Suppressed claim", [{ pageId: "Ada", stance: "knows" }], {
                        suppressed: true,
                    }),
                ],
            }),
        );
        const ada = items(result, "pages").find(({ id }) => id === "Ada")!.line;
        expect(ada).toContain('knows: "The gate opens"');
        expect(ada.match(/The gate opens/g)).toHaveLength(1);
        expect(ada).toContain('believes: "The key is copper" (private to Ada, also known to Ben)');
        expect(ada).not.toContain("Rain is coming");
        const text = items(result, "pages")
            .map(({ line }) => line)
            .join("\n");
        expect(text).toContain('knows: "Rain is coming"');
        expect(text).not.toMatch(/Stale claim|Suppressed claim|Unseen common fact/);
    });

    it("denies unknown secret facts while omitting common or known facts from does not know", async () => {
        const h = harness((text) => (text.includes(": ") ? [0, 1] : [1, 0]));
        const result = await retrieveLanes(
            h.host,
            input({
                stage: ["Ada", "Ben"],
                settings: pageSettings(),
                pages: [page("Ada", { type: "character" }), page("Ben", { type: "character" }), page("Cara")],
                events: [],
                facts: [
                    memoryFact(
                        "f-door",
                        "Hidden door",
                        [
                            { pageId: "Ben", stance: "knows" },
                            { pageId: "Ada", stance: "knows" },
                        ],
                        { visibility: "secret" },
                    ),
                    memoryFact("f-route", "Shared route", [
                        { pageId: "Ben", stance: "knows" },
                        { pageId: "Cara", stance: "knows" },
                        { pageId: "Ada", stance: "knows" },
                    ]),
                    memoryFact("f-news", "Public news", [
                        { pageId: "Ben", stance: "knows" },
                        { pageId: "Cara", stance: "knows" },
                    ]),
                    memoryFact("f-secret", "Still secret", [{ pageId: "Ben", stance: "knows" }], {
                        visibility: "secret",
                    }),
                ],
            }),
        );
        const ada = items(result, "pages").find(({ id }) => id === "Ada")!.line;
        expect(ada).toContain('knows: "Hidden door" (private to Ada, also known to Ben)');
        expect(ada.split("does not know: ")[1]).toBe('"Still secret"');
        const ben = items(result, "pages").find(({ id }) => id === "Ben")!.line;
        expect(ben).toContain('"Hidden door" (private to Ben, also known to Ada)');
        expect(ben).not.toContain("does not know:");
    });

    it("caps unknown secrets with on-stage holders ahead of newer off-stage holders", async () => {
        const h = harness((text) => (text.includes(": ") ? [0, 1] : [1, 0]));
        const result = await retrieveLanes(
            h.host,
            input({
                stage: ["Ada", "Ben"],
                settings: pageSettings(),
                pages: [page("Ada", { type: "character" }), page("Ben", { type: "character" }), page("Remote")],
                events: [],
                facts: [
                    memoryFact("f-stage", "Old stage secret", [{ pageId: "Ben", stance: "knows" }], {
                        visibility: "secret",
                        updatedAt: 1,
                    }),
                    ...Array.from({ length: RETRIEVAL_LIMITS.unawarePerCharacter + 2 }, (_, i) =>
                        memoryFact(`f-remote-${i}`, `Remote secret ${i}`, [{ pageId: "Remote", stance: "knows" }], {
                            visibility: "secret",
                            updatedAt: 10 + i,
                        }),
                    ),
                ],
            }),
        );
        const ada = items(result, "pages").find(({ id }) => id === "Ada")!.line;
        const denied = ada.split("does not know: ")[1].split("; ");
        expect(denied).toHaveLength(RETRIEVAL_LIMITS.unawarePerCharacter);
        expect(denied[0]).toBe('"Old stage secret"');
        expect(denied.slice(1)).toEqual(expect.arrayContaining(['"Remote secret 7"', '"Remote secret 6"']));
        expect(items(result, "pages").some(({ id }) => id === "Remote")).toBe(false);
    });

    it("hides never pages from items, attendance, private labels, sole-holder secrets and link traversal", async () => {
        const h = harness((text) => (text === "Veiled" ? [1, 0] : [0, 1]));
        for (const hideScene of [false, true]) {
            const result = await retrieveLanes(
                h.host,
                input({
                    stage: ["Ada", "Veiled"],
                    settings: pageSettings(),
                    entries: [entry("query", "Veiled", "user")],
                    window: { start: 0, dropped: new Set() },
                    pages: [
                        page("scene", {
                            type: "scene",
                            participants: ["Ada", "Veiled"],
                            contextMode: hideScene ? "never" : "auto",
                            sections: [],
                        }),
                        page("Ada", { type: "character", links: ["Veiled"] }),
                        page("Veiled", { contextMode: "never", links: ["BehindVeil"] }),
                        page("BehindVeil"),
                    ],
                    events: [],
                    facts: [
                        memoryFact(
                            "f-shared",
                            "Shared secret",
                            [
                                { pageId: "Ada", stance: "knows" },
                                { pageId: "Veiled", stance: "knows" },
                            ],
                            { visibility: "secret" },
                        ),
                        memoryFact("f-veiled", "Only hidden holder", [{ pageId: "Veiled", stance: "knows" }], {
                            visibility: "secret",
                        }),
                    ],
                }),
            );
            const card = await spentCard(result, 10000);
            const text = card.stable + card.volatile;
            expect(text).toContain('knows: "Shared secret" (private to Ada)');
            expect(text).not.toMatch(/Veiled|BehindVeil|Only hidden holder/);
            if (hideScene) expect(text).not.toContain("[m:scene]");
            else expect(text).toContain("present: Ada");
            expect(result.excluded).toContainEqual({ id: "Veiled", kind: "page", lane: "pages", reason: "never" });
            if (hideScene)
                expect(result.excluded).toContainEqual({
                    id: "scene",
                    kind: "page",
                    lane: "required",
                    reason: "never",
                });
            expect(h.calls.flat().join("\n")).not.toContain("Veiled: currentState");
        }
    });

    it.each([
        { branch: "target zero", mode: "off", status: "off" },
        { branch: "similarity reaches 0.6", mode: "similarity", status: "open" },
        { branch: "past reading after embedding failure", mode: "past-failed", status: "open" },
        { branch: "embedding failure without past reading", mode: "failed", status: "embedding-failed" },
        { branch: "embeddings disabled", mode: "disabled", status: "closed" },
        { branch: "no query text", mode: "no-query", status: "closed" },
        { branch: "no eligible event", mode: "no-event", status: "closed" },
        { branch: "an unwarmed event text", mode: "cold", status: "embedding-cold" },
        { branch: "all event scores below 0.6", mode: "no-match", status: "no-match" },
    ])("reports the events decision for $branch", async ({ mode, status }) => {
        const query = mode === "past-failed" ? "Remember what happened before?" : "Continue.";
        const h = harness((text) => {
            const score = text === query ? 1 : mode === "similarity" ? 0.6 : 0.5;
            return [score, Math.sqrt(1 - score * score)];
        });
        if (mode === "failed" || mode === "past-failed" || mode === "off")
            h.control.error = new Error("Embedding unavailable");
        const events =
            mode === "no-event"
                ? [event("raw", ["query"])]
                : mode === "cold"
                  ? Array.from({ length: 101 }, (_, i) => event(`memory-${i}`))
                  : [
                        event("on-stage", ["old"], { participants: ["Ada"] }),
                        event("off-stage", ["old"], { participants: ["Rowan"] }),
                    ];
        const result = await retrieveLanes(
            h.host,
            input({
                events,
                stage: ["Ada"],
                entries: [entry("old"), entry("query", mode === "no-query" ? " " : query, "user")],
                settings: settings({
                    laneTargets: { flow: 0, pages: 0, events: mode === "off" ? 0 : 1000, evidence: 0, threads: 0 },
                }),
            }),
            { embeddings: mode !== "disabled" },
        );
        expect({
            status: result.eventsStatus,
            open: result.eventsOpen,
            candidates: items(result, "events").map(({ id, reason }) => ({ id, reason })),
        }).toEqual({
            status,
            open: status === "open",
            candidates:
                mode === "similarity"
                    ? [
                          { id: "on-stage", reason: "similarity" },
                          { id: "off-stage", reason: "similarity" },
                      ]
                    : mode === "past-failed"
                      ? [{ id: "on-stage", reason: "participants" }]
                      : [],
        });
    });

    it("keeps the events decision when only the later evidence pass fails", async () => {
        const h = harness((text) => (text === "beacon" ? [1, 0] : [0, 1]));
        const result = await retrieveLanes(
            h.host,
            input({
                events: [event("past", ["old"], { summary: "The gate opened" })],
                entries: [entry("old", "The beacon was blue"), entry("query", "beacon", "user")],
                window: { start: 1, dropped: new Set() },
                settings: settings({ laneTargets: { flow: 0, pages: 0, events: 1000, evidence: 1000, threads: 0 } }),
            }),
        );
        expect(result.eventsStatus).toBe("no-match");
        h.control.error = new Error("Evidence embeddings unavailable");
        const evidence = await result.evidence(new Set([0]));
        expect(evidence).toMatchObject([{ id: "old", reason: "lexicalMessage" }]);
        expect(result.similarity).toBe("failed");
        expect(result.eventsStatus).toBe("no-match");
    });

    it("opens events for user recollections in several languages or high similarity, retaining a relevance floor", async () => {
        const h = harness((text) => (text === "weak" ? [20, 99] : [1, 0]));
        // Cosine 5/13 is below the opening threshold but above the relevance floor.
        const moderate = event("moderate", ["old"], { summary: "below-open" });
        const g = harness((text) => (text === "below-open" ? [5, 12] : text === "weak" ? [20, 99] : [1, 0]));
        const cases = [
            { text: "Remember our promise?", past: true, open: true },
            { text: "Why did you leave?", past: true, open: true },
            { text: "약속 기억나?", past: true, open: true },
            { text: "왜 떠났어?", past: true, open: true },
            { text: "約束を覚えている？", past: true, open: true },
            { text: "なぜ帰ったの？", past: true, open: true },
            { text: "记得约定吗？", past: true, open: true },
            { text: "为什么离开？", past: true, open: true },
            { text: "為什麼離開？", past: true, open: true },
            { text: "Pass the salt.", past: false, open: false },
            { text: "Remember our promise?", role: "char" as const, past: true, open: false },
        ];
        for (const row of cases) {
            expect(readsAsPast([row.text]), row.text).toBe(row.past);
            const result = await retrieveLanes(
                g.host,
                input({
                    events: [moderate, event("weak")],
                    entries: [entry("old"), entry("query", row.text, row.role ?? "user")],
                }),
            );
            expect(result.eventsOpen, `${row.role ?? "user"}: ${row.text}`).toBe(row.open);
            expect(
                items(result, "events").map(({ id }) => id),
                row.text,
            ).toEqual(row.open ? ["moderate"] : []);
        }
        const high = await retrieveLanes(h.host, input({ events: [event("high"), event("weak")] }));
        expect(high.eventsOpen).toBe(true);
        expect(items(high, "events").map(({ id }) => id)).toEqual(["high"]);
        const oldCue = await retrieveLanes(
            g.host,
            input({
                events: [moderate],
                entries: [
                    entry("old"),
                    entry("cue", "Remember?", "user"),
                    ...Array.from({ length: RETRIEVAL_LIMITS.queryMessages }, (_, i) =>
                        entry(`new-${i}`, "Continue.", "user"),
                    ),
                ],
            }),
        );
        expect(oldCue.eventsOpen).toBe(false);
        const disabled = await retrieveLanes(
            h.host,
            input({ settings: settings({ laneTargets: { flow: 0, pages: 0, events: 0, evidence: 0, threads: 0 } }) }),
        );
        expect(disabled.eventsOpen).toBe(false);
        expect(disabled.similarity).toBe("off");
        expect(items(disabled, "events")).toEqual([]);
    });

    it("reuses writer-warmed summary and key-line vectors and ranks on cosine rather than magnitude", async () => {
        const vectors: Record<string, number[]> = {
            "Aligned quote": [0.01, 0],
            "Large weak vector": [100, 1000],
            "Unrelated summary": [0, 2],
        };
        const h = harness((text) => vectors[text] ?? [1, 0]);
        const aligned = event("aligned", ["old"], {
            summary: " Unrelated summary \n",
            keyLines: [
                { speaker: "A", text: " Aligned quote " },
                { speaker: "B", text: "Aligned quote" },
                { speaker: "", text: " \n" },
            ],
        });
        const weak = event("weak", ["old"], { summary: " Large weak vector " });
        expect(eventVectorTexts(aligned)).toEqual(["Unrelated summary", "Aligned quote"]);
        // This is the writer's warming seam, using explicit expected texts, not retrieval's text builder.
        await new HypaProcesser(h.host.embeddings, h.host.db.hypaModel).addText([
            "Unrelated summary",
            "Aligned quote",
            "Large weak vector",
        ]);
        h.calls.length = 0;
        const result = await retrieveLanes(
            h.host,
            input({ events: [weak, aligned], entries: [entry("old"), entry("query", "Continue.", "user")] }),
        );
        expect(result.similarity).toBe("used");
        expect(result.eventsOpen).toBe(true);
        expect(items(result, "events").map(({ id }) => id)).toEqual(["aligned"]);
        expect(items(result, "events")[0].score).toBeCloseTo(0.8);
        expect(h.calls).toEqual([["Continue."]]);
    });

    it("omits inactive and fully raw events and orders flow by chat position without counting blank replies", async () => {
        const h = harness();
        const entries = [
            entry("old"),
            entry("middle"),
            entry("blank", " \n"),
            entry("new-user", "Remember?", "user"),
            entry("new-reply"),
        ];
        const events = [
            event("new", ["new-reply"]),
            event("middle", ["middle"]),
            event("old"),
            event("retracted", ["old"], { status: "retracted" }),
            event("stale", ["old"], { status: "stale" }),
            event("suppressed", ["old"], { suppressed: true }),
        ];
        const result = await retrieveLanes(
            h.host,
            input({
                events,
                entries,
                window: { start: 3, dropped: new Set([0, 1]) },
                settings: settings({ flowEvents: 2 }),
            }),
        );
        expect(items(result, "events").map(({ id }) => id)).toEqual(["middle", "old"]);
        expect(result.excluded).toEqual(
            expect.arrayContaining([
                { id: "new", kind: "event", lane: "events", reason: "not-relevant" },
                { id: "stale", kind: "event", lane: "events", reason: "stale" },
                { id: "suppressed", kind: "event", lane: "events", reason: "never" },
            ]),
        );
        expect(items(result, "flow").map(({ id }) => id)).toEqual(["new", "middle"]);
        const card = await spentCard(result, 100);
        expect(card.stable).not.toMatch(/retracted|stale|suppressed/);
        expect(card.volatile).not.toMatch(/retracted|stale|suppressed|\[m:new\]/);
        expect(items(result, "flow").map(({ line }) => line)).toEqual([
            "[m:flow:new] 1 turn ago: new",
            "[m:flow:middle] 2 turns ago: middle",
        ]);
    });

    it("takes bounded source excerpts before lexical evidence and still finds evidence with events closed", async () => {
        const h = harness((text) => (["event summary", "beacon", "beacon raw"].includes(text) ? [1, 0] : [5, 12]));
        const longExcerpt = `beacon ${"x".repeat(450)}`;
        const entries = [
            entry("source0", "No match"),
            entry("source1", `Preface\n\n${longExcerpt}\n\nAfterword`),
            entry("source2", "beacon source two"),
            ...Array.from({ length: 8 }, (_, i) =>
                entry(`lexical${i}`, `Preface ${i}\n\nbeacon lexical ${i}\n\nAfterword ${i}`),
            ),
            entry("uncovered", "beacon uncovered"),
            entry("raw-source", "beacon raw", "user"),
            entry("query", "beacon", "user"),
        ];
        const remembered = event("remembered", ["source0", "source1", "source2", "raw-source"], {
            summary: "event summary",
        });
        for (const open of [true, false]) {
            h.calls.length = 0;
            const result = await retrieveLanes(
                h.host,
                input({
                    events: [{ ...remembered, summary: open ? "event summary" : "quiet summary" }],
                    entries,
                    window: { start: 12, dropped: new Set(Array.from({ length: 11 }, (_, i) => i)) },
                    settings: settings({
                        laneTargets: { flow: 0, pages: 0, events: 1000, evidence: 1000, threads: 0 },
                    }),
                }),
            );
            expect(result.eventsOpen).toBe(open);
            const evidence = items(result, "evidence");
            if (open) {
                expect(evidence.slice(0, 2).map(({ id, requires, reason }) => ({ id, requires, reason }))).toEqual([
                    { id: "source2", requires: "events:remembered", reason: "eventSource" },
                    { id: "source1", requires: "events:remembered", reason: "eventSource" },
                ]);
                expect(evidence[1].line).toBe(
                    `[m:source1] character: "${longExcerpt.slice(0, RETRIEVAL_LIMITS.excerptChars)}"`,
                );
                expect(evidence.filter(({ reason }) => reason === "eventSource")).toHaveLength(
                    RETRIEVAL_LIMITS.excerptsPerEvent,
                );
            }
            expect(evidence.find(({ id }) => id === "lexical7")?.reason).toBe("matchedMessage");
            expect(evidence.some(({ id }) => ["uncovered", "raw-source", "query"].includes(id))).toBe(false);
            const documents = h.calls
                .flat()
                .filter((text) => !["beacon", "beacon raw", "event summary", "quiet summary"].includes(text));
            expect(documents.length).toBeGreaterThan(0);
            expect(
                documents.every(
                    (text) =>
                        text.length <= RETRIEVAL_LIMITS.excerptChars &&
                        !text.includes("Preface") &&
                        !text.includes("Afterword"),
                ),
            ).toBe(true);
            const card = await spentCard(result, 1000);
            const admitted = card.items.filter(({ lane }) => lane === "evidence");
            expect(admitted).toHaveLength(RETRIEVAL_LIMITS.evidenceItems);
            if (open) expect(admitted.slice(0, 2).map(({ id }) => id)).toEqual(["source2", "source1"]);
        }
    });

    it("lists unfinished unassigned and on-stage threads while omitting ended, on-hold or off-stage threads", async () => {
        const h = harness();
        const threads: MemoryThread[] = [
            { id: "unassigned", title: "Find the key", who: [], state: "open" },
            { id: "paused", title: "Wait", who: ["alice"], state: "paused" },
            { id: "progress", title: "Search", who: ["alice"], state: "progress" },
            { id: "partial", title: "Half done", who: ["alice"], state: "partial" },
            { id: "absent", title: "Elsewhere", who: ["bob"], state: "open" },
            { id: "done", title: "Finished", who: ["alice"], state: "done" },
            { id: "cancelled", title: "Abandoned", who: [], state: "cancelled" },
        ];
        for (const target of [1000, 0]) {
            const result = await retrieveLanes(
                h.host,
                input({
                    events: [],
                    threads,
                    stage: ["alice"],
                    settings: settings({ laneTargets: { flow: 0, pages: 0, events: 0, evidence: 0, threads: target } }),
                }),
            );
            expect(
                items(result, "threads")
                    .map(({ id }) => id)
                    .sort(),
            ).toEqual(target ? ["partial", "progress", "unassigned"] : []);
            expect(result.excluded).toContainEqual({
                id: "paused",
                kind: "thread",
                lane: "threads",
                reason: "on-hold",
            });
        }
    });

    it("reports an on-hold thread when the threads lane target is zero", async () => {
        const { host } = harness();
        const result = await retrieveLanes(
            host,
            input({
                events: [],
                threads: [{ id: "promise", title: "Keep the promise", who: ["alice"], state: "paused" }],
                stage: ["alice"],
                settings: settings({ laneTargets: { flow: 0, pages: 0, events: 0, evidence: 0, threads: 0 } }),
            }),
        );
        expect(items(result, "threads")).toEqual([]);
        expect(result.excluded).toEqual([{ id: "promise", kind: "thread", lane: "threads", reason: "on-hold" }]);
    });

    it("excludes an on-hold thread with its hold reason even when all its people are off stage", async () => {
        const { host } = harness();
        const threads: MemoryThread[] = [
            { id: "promise", title: "Keep the promise", who: ["bob", "cara"], state: "paused" },
            { id: "done", title: "Finished", who: ["bob"], state: "done" },
            { id: "cancelled", title: "Abandoned", who: ["cara"], state: "cancelled" },
        ];
        for (const stage of [["alice"], ["bob", "cara"]]) {
            const result = await retrieveLanes(
                host,
                input({
                    events: [],
                    threads,
                    stage,
                    settings: settings({ laneTargets: { flow: 0, pages: 0, events: 0, evidence: 0, threads: 1000 } }),
                }),
            );
            expect(items(result, "threads")).toEqual([]);
            expect(result.excluded).toEqual([{ id: "promise", kind: "thread", lane: "threads", reason: "on-hold" }]);
        }
    });

    it("caps ranked event and thread candidates before token counting and marks the cut candidates as budget", async () => {
        const h = harness();
        const events = Array.from({ length: RETRIEVAL_LIMITS.eventCandidates + 2 }, (_, i) =>
            event(`event${i}`, [`source${i}`]),
        );
        const threads: MemoryThread[] = Array.from({ length: RETRIEVAL_LIMITS.threadCandidates + 2 }, (_, i) => ({
            id: `thread${i}`,
            title: `Thread ${i}`,
            who: [],
            state: "open",
        }));
        const result = await retrieveLanes(
            h.host,
            input({
                events,
                threads,
                entries: [...events.map((_, i) => entry(`source${i}`)), entry("query", "Continue.", "user")],
                window: { start: events.length, dropped: new Set() },
                settings: settings({ laneTargets: { flow: 0, pages: 0, events: 1000, evidence: 0, threads: 1000 } }),
            }),
        );
        expect(items(result, "events").map(({ id }) => id)).toEqual(
            events
                .slice(2)
                .toReversed()
                .map(({ id }) => id),
        );
        expect(items(result, "threads").map(({ id }) => id)).toEqual(
            threads
                .slice(2)
                .toReversed()
                .map(({ id }) => id),
        );
        expect(result.excluded).toHaveLength(4);
        expect(result.excluded).toEqual(
            expect.arrayContaining([
                ...["event0", "event1"].map((id) => ({ id, kind: "event", lane: "events", reason: "budget" })),
                ...["thread0", "thread1"].map((id) => ({ id, kind: "thread", lane: "threads", reason: "budget" })),
            ]),
        );
        const counted: string[] = [];
        await buildMemoryCard(
            {
                tokenizeChat: async ({ content }) => {
                    if (content.startsWith("[m:")) counted.push(content);
                    return 1;
                },
            },
            { maximum: 10000, lanes: result.lanes },
        );
        expect(counted).toHaveLength(RETRIEVAL_LIMITS.eventCandidates + RETRIEVAL_LIMITS.threadCandidates);
        expect(counted.join("\n")).not.toMatch(/\[m:(?:event|thread)[01]\]/);
    });

    it("returns a redacted failed similarity result when the embedding provider fails", async () => {
        const h = harness();
        const key = h.host.db.hypaCustomSettings.key;
        h.control.error = new Error(`Provider rejected ${key} ${encodeURIComponent(key)} memory-secret`);
        const result = await retrieveLanes(h.host, input({ settings: settings({ flowEvents: 1 }) }));
        expect(result.similarity).toBe("failed");
        expect(result.failure).toContain("Provider rejected");
        expect(result.failure).toContain("[redacted]");
        expect(result.failure).not.toContain(key);
        expect(result.failure).not.toContain(encodeURIComponent(key));
        expect(result.failure).not.toContain("memory-secret");
        const card = await spentCard(result, 100);
        expect(card.stable).toContain("[m:flow:memory]");
    });

    it("propagates cancellation from the host fence after embedding success or failure", async () => {
        for (const fails of [false, true]) {
            const h = harness();
            const cancellation = new Error("Job cancelled");
            if (fails) h.control.error = new Error("Provider unavailable");
            h.control.afterFetch = () => {
                h.control.cancelled = cancellation;
            };
            await expect(retrieveLanes(h.host, input())).rejects.toBe(cancellation);
        }
    });
});

it.each(["required", "pages"] as const)(
    "filters relationship lines by the send's cast in the %s lane",
    async (lane) => {
        const h = harness();
        const ada = page("Ada", {
            type: "character",
            contextMode: lane === "required" ? "always" : "auto",
            sections: [
                section(
                    "relationships",
                    [
                        "* CAPTAIN  VALE: trusted",
                        "- Cara: friendly",
                        "- Dara: wary",
                        "- Eve: loyal",
                        "- Rowan: distant",
                        "- Rowan and Cara: rivals",
                        "- Ada: self",
                        "- A stranger: owes a favor",
                    ].join("\n"),
                ),
            ],
        });
        const result = await retrieveLanes(
            h.host,
            input({
                events: [],
                settings:
                    lane === "required"
                        ? settings({ laneTargets: { flow: 0, pages: 0, events: 0, evidence: 0, threads: 0 } })
                        : pageSettings(),
                entries: [entry("query", "Cara is here", "user")],
                stage: ["Ada", "Ben"],
                pages: [
                    ada,
                    page("Ben", { aliases: ["Captain\tVale"] }),
                    page("Cara", { links: ["Dara"] }),
                    page("Dara"),
                    page("Eve", { contextMode: "always" }),
                    page("Rowan"),
                ],
            }),
        );
        const line = items(result, lane).find(({ id }) => id === "Ada")!.line;
        expect(line).toContain("* CAPTAIN VALE: trusted");
        expect(line).toContain("- Cara: friendly");
        expect(line).toContain("- Dara: wary");
        expect(line).toContain("- Eve: loyal");
        expect(line).toContain("- Rowan and Cara: rivals");
        expect(line).toContain("- A stranger: owes a favor");
        expect(line).not.toContain("- Rowan: distant");
        expect(line).not.toContain("- Ada: self");
        expect(ada.sections[0].body).toContain("- Rowan: distant");
    },
);

it("keeps unknown relationship names, matches names at word edges only, and never matches a never page", async () => {
    const h = harness();
    const result = await retrieveLanes(
        h.host,
        input({
            events: [],
            settings: pageSettings(),
            stage: ["Ada", "Veiled"],
            pages: [
                page("Ada", {
                    type: "character",
                    sections: [
                        section(
                            "relationships",
                            [
                                "- A stranger: helpful",
                                "- Hidden name: trusted",
                                "- Rowan: distant",
                                "- Someone: even-tempered",
                                "- 카라는 적",
                            ].join("\n"),
                        ),
                    ],
                }),
                page("Veiled", { aliases: ["Hidden name"], contextMode: "never", links: ["Rowan"] }),
                page("Rowan"),
                page("Eve"),
                page("카라"),
            ],
        }),
    );
    const line = items(result, "pages").find(({ id }) => id === "Ada")!.line;
    expect(line).toContain("- A stranger: helpful");
    expect(line).toContain("- Hidden name: trusted");
    expect(line).toContain("- Someone: even-tempered");
    expect(line).not.toContain("- Rowan: distant");
    expect(line).not.toContain("- 카라는 적");
});

it("keeps a relationship line containing an ordinary word and filters actual off-cast names", async () => {
    const h = harness();
    const result = await retrieveLanes(
        h.host,
        input({
            events: [],
            settings: pageSettings(),
            entries: [entry("query", "The evening ended.", "user")],
            stage: ["Ada"],
            pages: [
                page("Ada", {
                    type: "character",
                    sections: [
                        section(
                            "relationships",
                            [
                                "- Keeps to an evening routine",
                                "- (eVe) is a distant acquaintance",
                                "- リンには礼儀正しい",
                            ].join("\n"),
                        ),
                    ],
                }),
                page("Eve"),
                page("リン"),
            ],
        }),
    );
    const line = items(result, "pages").find(({ id }) => id === "Ada")?.line;
    expect(line).toContain("- Keeps to an evening routine");
    expect(line).not.toContain("- (eVe) is a distant acquaintance");
    expect(line).not.toContain("- リンには礼儀正しい");
});

it("sends a single relationship line whole even when it names an off-cast page", async () => {
    const h = harness();
    const result = await retrieveLanes(
        h.host,
        input({
            events: [],
            settings: pageSettings(),
            stage: ["Ada"],
            pages: [
                page("Ada", { type: "character", sections: [section("relationships", "- Rowan: distant")] }),
                page("Rowan"),
            ],
        }),
    );
    expect(items(result, "pages").find(({ id }) => id === "Ada")!.line).toContain("relationships: - Rowan: distant");
});

it("omits a character page when filtering leaves no relationship lines or other content", async () => {
    const h = harness();
    const result = await retrieveLanes(
        h.host,
        input({
            events: [],
            settings: pageSettings(),
            stage: ["Ada"],
            pages: [
                page("Ada", {
                    type: "character",
                    sections: [section("relationships", "- Rowan: distant\n* Rowan: wary")],
                }),
                page("Rowan"),
            ],
        }),
    );
    expect(items(result, "pages").some(({ id }) => id === "Ada")).toBe(false);
    expect(result.excluded).toContainEqual({ id: "Ada", kind: "page", lane: "pages", reason: "not-relevant" });
});

it("places a greeting-only event at the greeting and excerpts it through either evidence pass", async () => {
    const { host } = harness();
    const greeting = { fmIndex: -1, hash: "beacon greeting" };
    for (const eventsOpen of [true, false]) {
        const request = input({
            events: [event("opening", [], { greeting, summary: "The beacon is blue." })],
            entries: [
                { messageId: undefined, role: undefined, greeting, text: "The beacon is blue." },
                entry("query", "beacon", "user"),
            ],
            settings: settings({
                laneTargets: { flow: 0, pages: 0, events: eventsOpen ? 1000 : 0, evidence: 1000, threads: 0 },
            }),
        });
        const prepared = await prepareRetrieval(request);
        expect(prepared.placed.map(({ event, place, sources }) => ({ id: event.id, place, sources }))).toEqual([
            { id: "opening", place: 0, sources: [0] },
        ]);
        const result = await retrieveLanes(host, request);
        expect(result.eventsOpen).toBe(eventsOpen);
        expect(items(result, "evidence")).toEqual([
            expect.objectContaining({
                id: MEMORY_GREETING_EVIDENCE_ID,
                line: `[m:${MEMORY_GREETING_EVIDENCE_ID}] character: "The beacon is blue."`,
                reason: eventsOpen ? "eventSource" : "matchedMessage",
            }),
        ]);
    }
});

it.each([
    { reason: "eventSource", eventsOpen: true },
    { reason: "matchedMessage", eventsOpen: false },
])("excerpts a moved greeting as $reason and omits edited text even when kept", async ({ reason, eventsOpen }) => {
    const { host } = harness();
    const recorded = { fmIndex: -1, hash: "original beacon" };
    for (const current of [
        { ...recorded, fmIndex: 0 },
        { ...recorded, hash: "edited beacon" },
    ]) {
        const moved = current.hash === recorded.hash;
        for (const kept of [false, true]) {
            const result = await retrieveLanes(
                host,
                input({
                    events: [event("opening", [], { greeting: recorded, ...(kept ? { greetingKept: current } : {}) })],
                    entries: [
                        {
                            messageId: undefined,
                            role: undefined,
                            greeting: current,
                            text: moved ? "The beacon is blue." : "The beacon is now red.",
                        },
                        entry("query", "beacon", "user"),
                    ],
                    settings: settings({
                        laneTargets: {
                            flow: 0,
                            pages: 0,
                            events: eventsOpen ? 1000 : 0,
                            evidence: 1000,
                            threads: 0,
                        },
                    }),
                }),
            );
            expect(result.eventsOpen).toBe(eventsOpen);
            expect(items(result, "evidence"), JSON.stringify({ current, kept, eventsOpen })).toEqual(
                moved
                    ? [
                          expect.objectContaining({
                              id: MEMORY_GREETING_EVIDENCE_ID,
                              line: `[m:${MEMORY_GREETING_EVIDENCE_ID}] character: "The beacon is blue."`,
                              reason,
                          }),
                      ]
                    : [],
            );
        }
    }
});
