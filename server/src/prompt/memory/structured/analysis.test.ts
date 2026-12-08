// @vitest-environment node
import { describe, expect, it, onTestFinished } from "vitest";
import type { Message } from "../../../../../shared/database.ts";
import type { MemoryEvent, MemoryThread } from "../../../../../shared/structuredMemory.ts";
import { createKindRegistry, DEFAULT_RESOURCE_KINDS } from "../../../data/kinds.ts";
import { greetingSourceHash, messageSourceHash } from "../../../data/memoryStore.ts";
import { createResourceStore } from "../../../data/resourceStore.ts";
import { memoryRecords, writeMemory } from "../../../tests/memoryFixtures.ts";
import { admitAnalysis, parseAnalysis } from "./analysis.ts";
import { withRetractedEvidence } from "./reconcile.ts";

const draft = (overrides: Record<string, unknown> = {}) => ({
    title: "The promise",
    summary: "Cara promises to return.",
    participants: [],
    keyLines: [],
    stateChanges: [],
    knowledge: [],
    relationshipShifts: [],
    openThreads: { add: [], close: [], transitions: [] },
    ...overrides,
});

function quotedAnalysis(overrides: Record<string, unknown>, source: string, quoteTags?: ReadonlyMap<string, string>) {
    const parsed = parseAnalysis(JSON.stringify(draft(overrides)), null, { quoteTags });
    if (!parsed.ok) throw new Error(parsed.error);
    const messages: Message[] = [{ chatId: "speech", role: "char", data: source }];
    const admitted = admitAnalysis({
        draft: parsed.analysis.event,
        warnings: parsed.warnings,
        window: { messages, sources: [{ messageId: "speech", index: 0, hash: messageSourceHash(messages[0]) }] },
        messages,
        runId: "run",
        pages: new Set(["cara"]),
        threads: new Map(),
        lastEvent: null,
        newId: () => "event",
    });
    return { parsed, admitted };
}

const quotedState = (quote: string) => ({ pageId: "cara", section: "condition", before: "", after: "Ready", quote });
const quotedKnowledge = (quote: string) => ({ pageId: "cara", fact: "The gate is open", stance: "knows", quote });

describe("analysis admission", () => {
    it("resolves speech, sentence and raw key-line references before dropping or capping key lines", () => {
        const tags = new Map([
            ["q1", "I will return."],
            ["s1", "The gate is open."],
            ["s2", "The final signal."],
        ]);
        const kept = [
            { speaker: "Cara", text: "I will return." },
            { speaker: "Cara", text: "The gate is open." },
            ...["Third line.", "Fourth line.", "Fifth line."].map((text) => ({ speaker: "Cara", text })),
        ];
        const { parsed, admitted } = quotedAnalysis(
            {
                keyLines: [
                    null,
                    { speaker: "Cara", text: "@q1" },
                    { speaker: "Cara", text: "@s1" },
                    ...kept.slice(2),
                    { speaker: "Cara", text: "@s2" },
                ],
                stateChanges: ["@q1", "@s1", "@k2", "@k7"].map(quotedState),
                knowledge: ["@q1", "@s1", "@k2", "@k7"].map(quotedKnowledge),
            },
            '"I will return." The gate is open. Third line. Fourth line. Fifth line. The final signal.',
            tags,
        );
        const quotes = ["I will return.", "The gate is open.", "I will return.", "The final signal."];
        expect(parsed.analysis.event.keyLines).toEqual(kept);
        expect(parsed.analysis.event.stateChanges).toEqual(quotes.map(quotedState));
        expect(parsed.analysis.event.knowledge).toEqual(quotes.map(quotedKnowledge));
        expect(parsed.warnings).toEqual([
            { kind: "malformed", detail: "keyLines: 1" },
            { kind: "capped", detail: "keyLines: 1" },
        ]);
        expect(admitted.event.keyLines).toEqual(kept);
        expect(admitted.event.stateChanges).toEqual(quotes.map(quotedState));
        expect(admitted.event.knowledge).toEqual(quotes.map(quotedKnowledge));
        expect(admitted.unverified).toEqual([]);
    });

    it("retains unknown references for quoteNotFound unless that literal text is source evidence", () => {
        const lines = ["@q99", "@s99", "@k1", "@s98"].map((text) => ({ speaker: "Cara", text }));
        const { parsed, admitted } = quotedAnalysis(
            {
                keyLines: lines,
                stateChanges: ["@q99", "@s99", "@k99", "@s98"].map(quotedState),
                knowledge: ["@q99", "@s99", "@k99", "@s98"].map(quotedKnowledge),
            },
            "The literal reference is @s98.",
            new Map([["q1", "Known speech."]]),
        );
        expect(parsed.analysis.event.keyLines).toEqual(lines);
        expect(parsed.analysis.event.stateChanges).toEqual(["@q99", "@s99", "@k99", "@s98"].map(quotedState));
        expect(admitted.event.keyLines).toEqual([{ speaker: "Cara", text: "@s98" }]);
        expect(admitted.event.stateChanges).toEqual([quotedState("@s98")]);
        expect(admitted.event.knowledge).toEqual([quotedKnowledge("@s98")]);
        expect(admitted.unverified).toEqual([
            ...["@q99", "@s99", "@k1"].map((text) => ({ kind: "keyLine", text, reason: "quoteNotFound" })),
            ...["stateChange", "knowledge"].flatMap((kind) =>
                ["@q99", "@s99", "@k99"].map((text) => ({ kind, text, reason: "quoteNotFound" })),
            ),
        ]);
    });

    it.each([
        {
            name: "a verbatim copy",
            source: '"Stay here." Gate open.',
            copy: '"Stay here." Gate open.',
            stored: '"Stay here." Gate open.',
        },
        {
            name: "a copy across tagged segments",
            source: '"Stay here." Gate open.',
            copy: '[q1] "Stay here." [s1] Gate open.',
            stored: '"Stay here." Gate open.',
        },
        {
            name: "literal marks already in the source",
            source: '[q1] "Stay here." [s1] Gate open.',
            copy: '[q1] "Stay here." [s1] Gate open.',
            stored: '[q1] "Stay here." [s1] Gate open.',
        },
    ])("admits $name and stores the matching source text", ({ source, copy, stored }) => {
        const { admitted } = quotedAnalysis(
            {
                keyLines: [{ speaker: "Cara", text: copy }],
                stateChanges: [quotedState(copy)],
                knowledge: [quotedKnowledge(copy)],
            },
            source,
        );
        expect(admitted.event.keyLines).toEqual([{ speaker: "Cara", text: stored }]);
        expect(admitted.event.stateChanges).toEqual([quotedState(stored)]);
        expect(admitted.event.knowledge).toEqual([quotedKnowledge(stored)]);
        expect(admitted.unverified).toEqual([]);
    });

    it("rejects copied marks that leave no source text", () => {
        const { admitted } = quotedAnalysis(
            {
                keyLines: [{ speaker: "Cara", text: "[q1] [s2] " }],
                stateChanges: [quotedState("[q1] [s2] ")],
                knowledge: [quotedKnowledge("[q1] [s2] ")],
            },
            "There is actual text here.",
        );
        expect(admitted.event).toMatchObject({ keyLines: [], stateChanges: [], knowledge: [] });
        expect(admitted.unverified).toEqual(
            ["keyLine", "stateChange", "knowledge"].map((kind) => ({
                kind,
                text: "[q1] [s2] ",
                reason: "quoteNotFound",
            })),
        );
    });

    it.each(["[q12] ", "[s12] "])("cuts before a copied %s mark when the character limit crosses it", (mark) => {
        for (let inside = 1; inside < mark.length; inside++) {
            const prefix = "x".repeat(300 - inside);
            const copy = prefix + mark + "The gate is open.";
            const { parsed, admitted } = quotedAnalysis(
                {
                    keyLines: [{ speaker: "Cara", text: copy }],
                    stateChanges: [quotedState(copy)],
                    knowledge: [quotedKnowledge(copy)],
                },
                prefix + "The gate is open.",
            );
            for (const event of [parsed.analysis.event, admitted.event]) {
                expect(event.keyLines, `cut ${inside} characters into ${mark}`).toEqual([
                    { speaker: "Cara", text: prefix },
                ]);
                expect(event.stateChanges).toEqual([quotedState(prefix)]);
                expect(event.knowledge).toEqual([quotedKnowledge(prefix)]);
            }
            expect(admitted.unverified).toEqual([]);
        }
    });

    it.each([
        { name: "a full string date", date: "2025/4/3", expected: { year: 2025, month: 4, day: 3 } },
        { name: "a yearless string date", date: "10-15", expected: { month: 10, day: 15 } },
        { name: "an impossible date", date: "2025-02-29", expected: undefined },
        { name: "a non-string date", date: { year: 2025, month: 4, day: 3 }, expected: undefined },
        { name: "no date", date: undefined, expected: undefined },
    ])("parses an answer with $name without losing its story time text", ({ date, expected }) => {
        const parsed = parseAnalysis(JSON.stringify(draft({ storyTime: { text: "At dawn", date } })));
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) throw new Error(parsed.error);
        expect(parsed.analysis.event.storyTime).toStrictEqual({
            text: "At dawn",
            ...(expected === undefined ? {} : { date: expected }),
        });
        expect(parsed.warnings).toEqual([]);
    });

    it.each([
        { name: "takes the answer's date", date: "10-15", expected: { month: 10, day: 15 } },
        {
            name: "keeps the stored date when the answer has none",
            date: undefined,
            expected: { year: 2025, month: 4, day: 3 },
        },
    ])("a repeat $name while keeping the stored story time text", ({ date, expected }) => {
        const messages: Message[] = ["first", "repeat"].map((chatId) => ({
            chatId,
            role: "char",
            data: "Cara promises to return.",
        }));
        const sources = messages.map((message, index) => ({
            messageId: message.chatId!,
            index,
            hash: messageSourceHash(message),
        }));
        const lastEvent = {
            ...memoryRecords(["stored"], "Cara promises to return.").events[0],
            createdRevision: 1,
            sources: [sources[0]],
            storyTime: { text: "The first morning", date: { year: 2025, month: 4, day: 3 } },
        };
        const parsed = parseAnalysis(JSON.stringify(draft({ storyTime: { text: "Later that evening", date } })));
        if (!parsed.ok) throw new Error(parsed.error);
        const admitted = admitAnalysis({
            draft: parsed.analysis.event,
            warnings: parsed.warnings,
            window: { messages: [messages[1]], sources: [sources[1]] },
            messages,
            runId: "repeat-run",
            pages: new Set(),
            threads: new Map(),
            lastEvent,
            newId: () => "new-event",
        });
        expect(admitted.repeated).toBe(true);
        expect(admitted.event.id).toBe("stored");
        expect(admitted.event.sources).toEqual(sources);
        expect(admitted.event.storyTime).toStrictEqual({ text: "The first morning", date: expected });
    });

    it("consolidates a repeated event and preserves every stored source", () => {
        const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
        const store = createResourceStore({ file: ":memory:", kinds });
        onTestFinished(() => store.close());
        const messages: Message[] = [
            { chatId: "first", role: "char", data: "Cara promises to return." },
            { chatId: "repeat", role: "char", data: "Cara promises to return." },
        ];
        store.put(kinds.get("characters")!, "c", { chaId: "c" }, null);
        store.applyChanges({
            chats: [
                {
                    characterId: "c",
                    chatId: "k",
                    baseRevision: null,
                    ops: [{ op: "create", chat: { name: "K", note: "", localLore: [], message: messages } }],
                },
            ],
        });
        const [first, repeat] = messages.map((message, index) => ({
            messageId: message.chatId!,
            index,
            hash: messageSourceHash(message),
        }));
        const stored = memoryRecords(["saved"], "Cara promises to return.").events[0];
        stored.sources = [null, first] as unknown as MemoryEvent["sources"];
        writeMemory(store, "c", "k", { events: [stored] });
        const lastEvent = store.memory.readRecord("c", "k", "events", stored.id)!.data;
        const parsed = parseAnalysis(JSON.stringify(draft({ title: stored.title, summary: stored.summary })));
        if (!parsed.ok) throw new Error(parsed.error);

        const admitted = admitAnalysis({
            draft: parsed.analysis.event,
            warnings: [],
            window: { messages: [messages[1]], sources: [repeat] },
            messages,
            runId: "repeat-run",
            pages: new Set(),
            threads: new Map(),
            lastEvent,
            newId: () => "new-event",
        });
        expect(admitted.repeated).toBe(true);
        expect(admitted.event.id).toBe(stored.id);
        writeMemory(store, "c", "k", { events: [admitted.event] });

        expect(store.memory.readRecord("c", "k", "events", stored.id)!.data.sources).toEqual([null, first, repeat]);
    });

    it.each([
        { windowType: "an ordinary later window", citeGreeting: false },
        { windowType: "a window with a new greeting citation", citeGreeting: true },
    ])("consolidates a repeat after the greeting moves for $windowType", ({ citeGreeting }) => {
        const text = "Cara, I will return.";
        const original = { fmIndex: 0, hash: greetingSourceHash(text) };
        const current = { ...original, fmIndex: 1 };
        const previous: Message = { chatId: "first", role: "char", data: "Cara made a promise." };
        const later: Message = { chatId: "later", role: "char", data: "Cara repeated her promise." };
        const first = { messageId: "first", index: 0, hash: messageSourceHash(previous) };
        const next = { messageId: "later", index: 1, hash: messageSourceHash(later) };
        const lastEvent = {
            ...memoryRecords(["saved"], "Cara promises to return.").events[0],
            createdRevision: 1,
            greeting: original,
            sources: [first],
        };
        const parsed = parseAnalysis(JSON.stringify(draft({ title: lastEvent.title, summary: lastEvent.summary })));
        if (!parsed.ok) throw new Error(parsed.error);

        const admitted = admitAnalysis({
            draft: parsed.analysis.event,
            warnings: parsed.warnings,
            window: {
                messages: [later],
                sources: [next],
                ...(citeGreeting ? { greeting: { source: current, text } } : {}),
            },
            messages: [previous, later],
            currentGreeting: current,
            runId: "repeat-run",
            pages: new Set(),
            threads: new Map(),
            lastEvent,
            newId: () => "new-event",
        });
        expect(admitted.repeated).toBe(true);
        expect(admitted.event).toMatchObject({
            id: "saved",
            greeting: original,
            repeatCount: 1,
            sources: [first, next],
        });
    });

    it("rejects user-only quotes as quoteNotFound under omission and keeps the full source coverage", () => {
        const messages: Message[] = [
            { chatId: "u", role: "user", data: "The secret is amber." },
            { chatId: "a", role: "char", data: "The gate is open." },
        ];
        const sources = messages.map((message, index) => ({
            messageId: message.chatId!,
            index,
            hash: messageSourceHash(message),
        }));
        const keyLines = [
            { speaker: "Uma", text: "The secret is amber." },
            { speaker: "Cara", text: "The gate is open." },
        ];
        const parsed = parseAnalysis(JSON.stringify(draft({ keyLines })));
        if (!parsed.ok) throw new Error(parsed.error);
        for (const setting of [{}, { omitUserMessages: false }, { omitUserMessages: true }]) {
            const admitted = admitAnalysis({
                ...setting,
                draft: parsed.analysis.event,
                warnings: [],
                window: { messages, sources },
                messages,
                runId: "run",
                pages: new Set(),
                threads: new Map(),
                lastEvent: null,
                newId: () => "event",
            });
            expect(admitted.event.keyLines).toEqual(setting.omitUserMessages ? [keyLines[1]] : keyLines);
            expect(admitted.unverified).toEqual(
                setting.omitUserMessages
                    ? [{ kind: "keyLine", text: "The secret is amber.", reason: "quoteNotFound" }]
                    : [],
            );
            expect(admitted.event.sources).toEqual(sources);
        }
    });

    it("replaces a repeated event's earlier thread moves so retracting it undoes the admitted moves", () => {
        const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
        const store = createResourceStore({ file: ":memory:", kinds });
        onTestFinished(() => store.close());
        const messages: Message[] = ["first", "repeat"].map((chatId) => ({
            chatId,
            role: "char",
            data: "Cara promises to return.",
        }));
        store.applyChanges({
            ops: [{ kind: kinds.get("characters")!, id: "c", baseRevision: null, data: { chaId: "c" } }],
            chats: [
                {
                    characterId: "c",
                    chatId: "k",
                    baseRevision: null,
                    ops: [{ op: "create", chat: { name: "K", note: "", localLore: [], message: messages } }],
                },
            ],
        });
        const [opening, repeated] = memoryRecords(["opening", "repeated"], "Cara promises to return.").events;
        repeated.sources = [{ messageId: "first", index: 0, hash: messageSourceHash(messages[0]) }];
        repeated.openThreads = {
            add: [],
            close: ["cancel"],
            transitions: [
                { threadId: "close", to: "progress" },
                { threadId: "advance", to: "paused" },
                { threadId: "unmoved", to: "partial" },
            ],
        };
        const threads: MemoryThread[] = [
            { id: "close", title: "Close", who: [], state: "progress", openedBy: "opening" },
            // A user reopened this thread after the event's earlier close.
            { id: "cancel", title: "Cancel", who: [], state: "open", openedBy: "opening" },
            { id: "advance", title: "Advance", who: [], state: "paused", openedBy: "opening" },
            { id: "unmoved", title: "Unmoved", who: [], state: "partial", openedBy: "opening" },
        ];
        writeMemory(store, "c", "k", { events: [opening, repeated], threads });
        const lastEvent = store.memory.readRecord("c", "k", "events", "repeated")!.data;
        const window = {
            messages: [messages[1]],
            sources: [{ messageId: "repeat", index: 1, hash: messageSourceHash(messages[1]) }],
        };
        const admitted = admitAnalysis({
            draft: {
                ...lastEvent,
                openThreads: {
                    add: [],
                    close: ["close"],
                    transitions: [
                        { threadId: "cancel", to: "cancelled" },
                        { threadId: "advance", to: "progress" },
                    ],
                },
            },
            warnings: [],
            window,
            runId: "repeat-run",
            pages: new Set(),
            threads: new Map(threads.map((thread) => [thread.id, thread])),
            lastEvent,
            messages,
            newId: () => "new-event",
        });
        expect(admitted.repeated).toBe(true);
        expect(admitted.event).toMatchObject({
            id: "repeated",
            repeatCount: 1,
            sources: [...lastEvent.sources, ...window.sources],
        });
        writeMemory(store, "c", "k", { events: [admitted.event], threads: admitted.threads });
        const saved = store.memory.readRecord("c", "k", "events", "repeated")!.data;
        for (const thread of [
            { ...threads[0], state: "done", closedBy: "repeated" },
            { ...threads[1], state: "cancelled", closedBy: "repeated" },
            { ...threads[2], state: "progress" },
            threads[3],
        ]) {
            expect(store.memory.readRecord("c", "k", "threads", thread.id)!.data).toEqual(thread);
        }

        writeMemory(
            store,
            "c",
            "k",
            withRetractedEvidence(
                store,
                { chaId: "c", chatId: "k" },
                {
                    events: [{ ...saved, status: "retracted" }],
                },
            ),
        );
        for (const thread of threads) {
            expect(store.memory.readRecord("c", "k", "threads", thread.id)!.data).toEqual({ ...thread, state: "open" });
        }
        expect(saved.openThreads).toEqual({
            add: [],
            close: ["close"],
            transitions: [
                { threadId: "unmoved", to: "partial" },
                { threadId: "cancel", to: "cancelled" },
                { threadId: "advance", to: "progress" },
            ],
        });
    });

    it("bounds strings and lists, reports discarded elements, and rounds and clamps axes", () => {
        const lines = Array.from({ length: 6 }, (_, i) => ({ speaker: "Cara", text: `Line ${i}` }));
        const threads = Array.from({ length: 9 }, (_, i) => ({ title: `Promise ${i}`, who: [] }));
        const parsed = parseAnalysis(
            `<Thoughts>{not JSON}</Thoughts>\n\`\`\`json\n${JSON.stringify({
                event: draft({
                    title: `${"t".repeat(119)}😀tail`,
                    summary: "s".repeat(801),
                    keyLines: [null, ...lines],
                    openThreads: { add: threads, close: [], transitions: [] },
                    axes: { persistence: -2, change: 1.6, reach: 20 },
                    grade: 99,
                    id: "model-owned-id",
                }),
                pageCandidates: [{ create: { type: "character", title: "Ignored" } }],
            })}\n\`\`\``,
        );
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) throw new Error(parsed.error);
        expect(parsed.analysis.event).toMatchObject({
            title: "t".repeat(119),
            summary: "s".repeat(800),
            keyLines: lines.slice(0, 5),
            openThreads: { add: threads.slice(0, 8), close: [], transitions: [] },
            axes: { persistence: 0, change: 2, reach: 3 },
        });
        expect(parsed.analysis.event).not.toHaveProperty("grade");
        expect(parsed.analysis.event).not.toHaveProperty("id");
        expect(parsed.analysis.pageCandidates).toEqual([]);
        expect(parsed.warnings).toEqual([
            { kind: "malformed", detail: "keyLines: 1" },
            { kind: "capped", detail: "keyLines: 1" },
            { kind: "capped", detail: "openThreads.add: 1" },
            { kind: "malformed", detail: "pageCandidates: 1" },
        ]);
    });

    it("names the parser's reason when the answer is not JSON", () => {
        expect(parseAnalysis('{"title": "The "promise""}')).toEqual({
            ok: false,
            reason: "invalidJson",
            error: expect.stringMatching(/^The model's answer is not valid JSON: \S/),
        });
    });

    it("rejects missing or mistyped required fields with the offending field name", () => {
        for (const field of [
            "title",
            "summary",
            "participants",
            "keyLines",
            "stateChanges",
            "knowledge",
            "relationshipShifts",
            "openThreads",
        ]) {
            for (const invalid of [undefined, 42]) {
                expect(parseAnalysis(JSON.stringify(draft({ [field]: invalid }))), field).toEqual({
                    ok: false,
                    reason: "invalidField",
                    error: expect.stringContaining(`"${field}"`),
                });
            }
        }
        for (const field of ["add", "close", "transitions"]) {
            expect(
                parseAnalysis(
                    JSON.stringify(draft({ openThreads: { add: [], close: [], transitions: [], [field]: null } })),
                ),
            ).toEqual({
                ok: false,
                reason: "invalidField",
                error: expect.stringContaining(`"openThreads.${field}"`),
            });
        }
    });

    it("stores summed event and knowledge grades and leaves missing or incomplete axes ungraded", () => {
        for (const [axes, grade] of [
            [{ persistence: 1, change: 2, reach: 3 }, 6],
            [undefined, undefined],
            [{ persistence: 3, change: 3 }, undefined],
        ] as const) {
            const parsed = parseAnalysis(
                JSON.stringify(
                    draft({
                        axes,
                        grade: 9,
                        knowledge: [
                            {
                                pageId: "cara",
                                fact: "She will return",
                                stance: "knows",
                                quote: "I will return.",
                                axes,
                                grade: 9,
                            },
                        ],
                    }),
                ),
            );
            if (!parsed.ok) throw new Error(parsed.error);
            const admitted = admitAnalysis({
                draft: parsed.analysis.event,
                warnings: parsed.warnings,
                window: {
                    messages: [{ chatId: "m1", role: "char", data: "I will return." }],
                    sources: [{ messageId: "m1", hash: "raw-message-hash", index: 0 }],
                },
                runId: "run",
                pages: new Set(["cara"]),
                threads: new Map(),
                lastEvent: null,
                messages: [],
                newId: () => "event",
            });
            expect(admitted.event.knowledge).toHaveLength(1);
            for (const record of [admitted.event, admitted.event.knowledge[0]]) {
                if (grade === undefined) {
                    expect(record).not.toHaveProperty("axes");
                    expect(record).not.toHaveProperty("grade");
                } else {
                    expect(record).toMatchObject({ axes, grade: 6 });
                }
            }
        }
    });
});

it("verifies a quote found only in the expanded greeting and stores its separate citation", () => {
    const keyLines = [{ speaker: "Cara", text: "Uma, I will return." }];
    const parsed = parseAnalysis(JSON.stringify(draft({ keyLines })));
    if (!parsed.ok) throw new Error(parsed.error);
    const greeting = { source: { fmIndex: 0, hash: "v3:unexpanded" }, text: "Uma, I will return." };
    const message: Message = { chatId: "a", role: "char", data: "The gate opens." };
    const sources = [{ messageId: "a", index: 0, hash: messageSourceHash(message) }];
    const admitted = admitAnalysis({
        draft: parsed.analysis.event,
        warnings: [],
        window: { messages: [message], sources, greeting },
        messages: [message],
        runId: "run",
        pages: new Set(),
        threads: new Map(),
        lastEvent: null,
        newId: () => "event",
    });
    expect(admitted.event.keyLines).toEqual(keyLines);
    expect(admitted.unverified).toEqual([]);
    expect(admitted.event.sources).toEqual(sources);
    expect(admitted.event.greeting).toEqual(greeting.source);
});

it("parses and admits scene.placePageId against live, newly created, and scene pages", () => {
    const message: Message = { chatId: "m1", role: "char", data: "We reached the North Harbor." };
    const sources = [{ messageId: "m1", index: 0, hash: messageSourceHash(message) }];
    const baseWindow = { messages: [message], sources };

    const valid = parseAnalysis(
        JSON.stringify(
            draft({
                scene: { participants: [], place: "North Harbor", placePageId: "  harbor  ", time: "", state: "" },
            }),
        ),
    );
    if (!valid.ok) throw new Error(valid.error);
    expect(valid.analysis.scene?.placePageId).toBe("harbor");
    const admittedValid = admitAnalysis({
        draft: valid.analysis.event,
        warnings: valid.warnings,
        window: baseWindow,
        messages: [message],
        runId: "run",
        pages: new Set(["scene", "harbor"]),
        scene: valid.analysis.scene,
        sceneId: "scene",
        threads: new Map(),
        lastEvent: null,
        newId: () => "event",
    });
    expect(admittedValid.scene?.placePageId).toBe("harbor");
    expect(admittedValid.warnings).toEqual([]);

    const createdTarget = parseAnalysis(
        JSON.stringify(
            draft({
                scene: { participants: [], place: "Inn", placePageId: "Cozy Inn", time: "", state: "" },
            }),
        ),
    );
    if (!createdTarget.ok) throw new Error(createdTarget.error);
    const admittedCreated = admitAnalysis({
        draft: createdTarget.analysis.event,
        warnings: createdTarget.warnings,
        window: baseWindow,
        messages: [message],
        runId: "run",
        pages: new Set(["scene"]),
        created: new Map([["cozy inn", "inn-id"]]),
        scene: createdTarget.analysis.scene,
        sceneId: "scene",
        threads: new Map(),
        lastEvent: null,
        newId: () => "event",
    });
    expect(admittedCreated.scene?.placePageId).toBe("inn-id");

    const selfLink = parseAnalysis(
        JSON.stringify(
            draft({ scene: { participants: [], place: "Self", placePageId: "scene", time: "", state: "" } }),
        ),
    );
    if (!selfLink.ok) throw new Error(selfLink.error);
    const admittedSelf = admitAnalysis({
        draft: selfLink.analysis.event,
        warnings: selfLink.warnings,
        window: baseWindow,
        messages: [message],
        runId: "run",
        pages: new Set(["scene"]),
        scene: selfLink.analysis.scene,
        sceneId: "scene",
        threads: new Map(),
        lastEvent: null,
        newId: () => "event",
    });
    expect(admittedSelf.scene?.placePageId).toBeUndefined();
    expect(admittedSelf.warnings).toContainEqual({ kind: "unknownPage", pageId: "scene", detail: "scene.placePageId" });

    const missing = parseAnalysis(
        JSON.stringify(
            draft({ scene: { participants: [], place: "Unknown", placePageId: "missing", time: "", state: "" } }),
        ),
    );
    if (!missing.ok) throw new Error(missing.error);
    const admittedMissing = admitAnalysis({
        draft: missing.analysis.event,
        warnings: missing.warnings,
        window: baseWindow,
        messages: [message],
        runId: "run",
        pages: new Set(["scene"]),
        scene: missing.analysis.scene,
        sceneId: "scene",
        threads: new Map(),
        lastEvent: null,
        newId: () => "event",
    });
    expect(admittedMissing.scene?.placePageId).toBeUndefined();
    expect(admittedMissing.warnings).toContainEqual({
        kind: "unknownPage",
        pageId: "missing",
        detail: "scene.placePageId",
    });
});

it("rejects the scene page as a fact holder or subject and preserves omitted visibility on knowledge drafts", () => {
    const parsed = parseAnalysis(
        JSON.stringify(
            draft({
                knowledge: [
                    { pageId: "scene", fact: "Scene cannot hold", stance: "knows", quote: "At dawn." },
                    {
                        pageId: "cara",
                        fact: "Secret omitted stays omitted",
                        stance: "knows",
                        subjectPageId: "scene",
                        knowers: ["scene", "cara"],
                        quote: "At dawn.",
                    },
                    {
                        pageId: "cara",
                        fact: "Explicit common reveal",
                        stance: "knows",
                        visibility: "common",
                        quote: "At dawn.",
                    },
                ],
            }),
        ),
    );
    if (!parsed.ok) throw new Error(parsed.error);
    const message: Message = { chatId: "m0", role: "char", data: "At dawn." };
    const admitted = admitAnalysis({
        draft: parsed.analysis.event,
        warnings: parsed.warnings,
        window: { messages: [message], sources: [{ messageId: "m0", index: 0, hash: messageSourceHash(message) }] },
        messages: [message],
        runId: "run",
        pages: new Set(["cara", "scene"]),
        sceneId: "scene",
        threads: new Map(),
        lastEvent: null,
        newId: () => "event",
    });

    expect(admitted.unverified).toEqual([{ kind: "knowledge", text: "At dawn.", reason: "unknownPage" }]);
    expect(admitted.warnings).toEqual(
        expect.arrayContaining([
            { kind: "unknownPage", pageId: "scene", detail: "knowledge.subjectPageId" },
            { kind: "unknownPage", pageId: "scene", detail: "knowledge.knowers" },
        ]),
    );
    expect(admitted.event.knowledge).toHaveLength(2);
    expect(admitted.event.knowledge[0].subjectPageId).toBeUndefined();
    expect(admitted.event.knowledge[0].visibility).toBeUndefined();
    expect(admitted.event.knowledge[0].knowers).toEqual(["cara"]);
    expect(admitted.event.knowledge[1].visibility).toBe("common");
});
