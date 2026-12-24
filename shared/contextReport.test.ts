import { describe, expect, it, vi } from "vitest";
import type { Message } from "./database.ts";
import {
    CONTEXT_MEMORY_EXCLUDED,
    type ContextDynamicSection,
    type ContextMemoryExcluded,
    type ContextReport,
    displacement,
    dynamicSlotFigures,
    eligibleHistory,
    fixedShare,
    historyDigest,
    parseContextReport,
    parseLoreBudgetStop,
    reportedLoreRejections,
    reportedMemoryExclusions,
    turnCount,
} from "./contextReport.ts";

// The context report's reader side (`shared/contextReport.ts`): what `parseContextReport` accepts
// and refuses, the history digest's sensitivity, and the pure meter helpers. The server's writer is
// covered by `server/src/tests/assemble*.test.ts`.

/** A complete valid report with every optional part; tests change one field at a time. */
function report(): ContextReport {
    return {
        v: 1,
        maxContext: 1000,
        maxResponse: 100,
        input: 640,
        sections: [
            { kind: "main", tokens: 200 },
            { kind: "description", tokens: 100 },
            { kind: "memory", tokens: 40 },
            { kind: "history", tokens: 300 },
        ],
        adjustment: -5,
        attributionExact: true,
        history: { total: 12, kept: 8, totalUser: 6, keptUser: 4, droppedTokens: 150 },
        trim: {
            headroom: 20,
            queue: [
                { tokens: 15, kind: "example", user: false },
                { tokens: 21, kind: "marker", user: false },
                { tokens: 30, kind: "message", user: true },
                { tokens: 25, kind: "message", user: false },
            ],
            replyPrefix: { messageId: "m9", tokens: 12 },
            perMessage: 3,
        },
        memory: { kind: "hypaV3", tokens: 40, budget: 200, coverage: "gap" },
        lore: {
            budgetUsed: 50,
            budget: 400,
            rejectedCount: 1,
            rejectedTokens: 30,
            rejected: [{ name: "Far kingdom", tokens: 30 }],
            active: 2,
        },
        tokenScope: '["gpt4o","","",false,"o200k",null,"none"]',
        historyDigest: "abc123",
    };
}

/** `report()` with `change` applied to a JSON copy (the stored form). */
function changed(change: (copy: Record<string, any>) => void): unknown {
    const copy = JSON.parse(JSON.stringify(report())) as Record<string, any>;
    change(copy);
    return copy;
}

const message = (chatId: string, role: Message["role"], data: string, disabled?: Message["disabled"]): Message => ({
    chatId,
    role,
    data,
    ...(disabled === undefined ? {} : { disabled }),
});

describe("parseLoreBudgetStop", () => {
    it("accepts a capped rejection summary and refuses malformed rejection lists", () => {
        const value = {
            budgetUsed: 12,
            budget: 100,
            rejectedCount: 9,
            rejectedTokens: 18,
            rejected: Array.from({ length: 8 }, (_, i) => ({ name: `entry ${i}`, tokens: 2 })),
        };
        expect(parseLoreBudgetStop(value)).toEqual(value);
        for (const rejected of [
            undefined,
            "entry",
            [{ name: 7, tokens: 2 }],
            [{ name: "entry", tokens: -1 }],
            [{ name: "n".repeat(81), tokens: 2 }],
            Array.from({ length: 9 }, () => ({ name: "entry", tokens: 2 })),
            [{ name: "entry", tokens: 2 }, ,],
        ]) {
            expect(parseLoreBudgetStop({ ...value, rejected }), JSON.stringify(rejected)).toBeNull();
        }
    });
});

describe("parseContextReport", () => {
    const quietThreads = Array.from({ length: 20 }, (_, i) => ({ id: `thread-${i}`, turns: 20 - i }));
    const memory = { kind: "structuredMemory", tokens: 40, coverage: "covered" };

    const characterItem = { id: "Ada", kind: "page", lane: "pages", reason: "similarity", tokens: 20, verified: true };

    it("preserves reports before slot diagnostics and accepts optional slot and events diagnostics unchanged", () => {
        const legacy = { ...report(), memory: { ...memory, items: [characterItem] } };
        expect(parseContextReport(legacy)).toBe(legacy);
        expect(parseContextReport(legacy)?.memory).toEqual(legacy.memory);
        for (const eventsStatus of ["off", "open", "closed", "no-match", "embedding-cold", "embedding-failed"]) {
            const stored = {
                ...report(),
                memory: {
                    ...memory,
                    eventsStatus,
                    items: [
                        {
                            ...characterItem,
                            slots: {
                                included: ["currentState", "inventory"],
                                omitted: {
                                    identity: "cold",
                                    condition: "empty",
                                    relationships: "filtered",
                                    goals: "not-matched",
                                    abilities: "budget",
                                },
                            },
                        },
                        { ...characterItem, id: "Ben", slots: { included: ["knowledge"] } },
                    ],
                },
            };
            expect(parseContextReport(stored)).toBe(stored);
        }
    });

    it.each([
        ["unknown status", { eventsStatus: "waiting" }],
        ["null slots", { slots: null }],
        ["array slots", { slots: [] }],
        ["missing included", { slots: {} }],
        ["unknown included slot", { slots: { included: ["biography"] } }],
        ["duplicate included slot", { slots: { included: ["inventory", "inventory"] } }],
        ["sparse included", { slots: { included: Array(1) } }],
        ["array omitted", { slots: { included: [], omitted: [] } }],
        ["unknown omitted slot", { slots: { included: [], omitted: { biography: "cold" } } }],
        ["unknown omission reason", { slots: { included: [], omitted: { inventory: "forgotten" } } }],
        ["included and omitted overlap", { slots: { included: ["inventory"], omitted: { inventory: "cold" } } }],
    ])("rejects slot diagnostics with %s", (_problem, fields) => {
        const { slots, ...memoryFields } = fields as Record<string, unknown>;
        const stored = {
            ...report(),
            memory: {
                ...memory,
                items: [{ ...characterItem, ...(Object.hasOwn(fields, "slots") ? { slots } : {}) }],
                ...memoryFields,
            },
        };
        expect(parseContextReport(stored)).toBeNull();
    });

    it.each([
        { form: "without reminder fields", fields: {} },
        { form: "with 20 of 21 due reminders", fields: { quietThreads, quietTotal: 21 } },
    ])("reads a Structured Memory report $form", ({ fields }) => {
        const stored = { ...report(), memory: { ...memory, ...fields } };
        expect(parseContextReport(stored)).toEqual(stored);
    });

    it.each([
        { problem: "21 entries", list: [...quietThreads, { id: "extra", turns: 1 }], total: 21 },
        {
            problem: "a repeated id",
            list: [
                { id: "key", turns: 2 },
                { id: "key", turns: 1 },
            ],
            total: 2,
        },
        { problem: "an invalid id", list: [{ id: "..", turns: 1 }], total: 1 },
        { problem: "a fractional turn count", list: [{ id: "key", turns: 1.5 }], total: 1 },
        { problem: "zero turns", list: [{ id: "key", turns: 0 }], total: 1 },
        { problem: "a total below the list length", list: quietThreads, total: 19 },
        { problem: "a fractional total", list: quietThreads, total: 20.5 },
    ])("rejects quiet thread reminders with $problem", ({ list, total }) => {
        const stored = { ...report(), memory: { ...memory, quietThreads: list, quietTotal: total } };
        expect(parseContextReport(stored)).toBeNull();
    });

    it("accepts a Structured Memory report that excludes an on-hold thread", () => {
        const stored = changed((copy) => {
            copy.memory = {
                kind: "structuredMemory",
                tokens: 40,
                budget: 200,
                coverage: "covered",
                excluded: [{ id: "promise", kind: "thread", lane: "threads", reason: "on-hold" }],
                excludedTotal: 1,
            };
        });
        expect(parseContextReport(stored)).toEqual(stored);
    });

    it.each(["toolSchemas", "interceptions"] as const)(
        "accepts an optional %s count outside input and rejects invalid counts",
        (kind) => {
            for (const count of [undefined, 0, 120.5]) {
                const stored = JSON.parse(JSON.stringify({ ...report(), [kind]: count }));
                expect(parseContextReport(stored)).toEqual(stored);
                expect(parseContextReport(stored)?.input).toBe(640);
            }
            for (const count of [-1, "120", null, Number.NaN, Number.POSITIVE_INFINITY]) {
                expect(parseContextReport({ ...report(), [kind]: count }), String(count)).toBeNull();
            }
        },
    );

    it("accepts Structured Memory and legacy reports but refuses malformed manifest fields", () => {
        const memory: NonNullable<ContextReport["memory"]> = {
            kind: "structuredMemory",
            tokens: 40,
            budget: 200,
            coverage: "covered",
            items: [{ id: "event", kind: "event", lane: "flow", reason: "recent", tokens: 20, verified: true }],
            excluded: [{ id: "old", kind: "event", lane: "events", reason: "stale" }],
            excludedTotal: 1,
            lanes: [{ lane: "flow", target: 100, spent: 20 }],
            confirmedThrough: "a2",
            writer: { state: "pending", reason: "due" },
            stages: [{ stage: "card", reason: "verified" }],
        };
        const valid = changed((copy) => {
            copy.memory = memory;
        });
        expect(parseContextReport(valid)).toEqual(valid);
        for (const kind of ["hypaV3", "hypaV2", "supa", "hanurai"]) {
            const legacy = changed((copy) => {
                copy.memory = { kind, tokens: 40, coverage: "unknown" };
            });
            expect(parseContextReport(legacy)).toEqual(legacy);
        }
        const malformed: [string, unknown][] = [
            ["items", {}],
            ["items.0.id", 7],
            ["items.0.kind", "summary"],
            ["items.0.lane", "future"],
            ["items.0.reason", null],
            ["items.0.tokens", -1],
            ["items.0.verified", "yes"],
            ["items.0.verified", undefined],
            ["excluded", {}],
            ["excluded.0.id", 7],
            ["excluded.0.kind", "summary"],
            ["excluded.0.lane", "future"],
            ["excluded.0.reason", "other"],
            ["excluded", Array.from({ length: CONTEXT_MEMORY_EXCLUDED + 1 }, () => memory.excluded![0])],
            ["excludedTotal", -1],
            ["lanes", {}],
            ["lanes.0.lane", "future"],
            ["lanes.0.target", -1],
            ["lanes.0.spent", "20"],
            ["lanes", [memory.lanes![0], memory.lanes![0]]],
            ["confirmedThrough", 2],
            ["writer", null],
            ["writer.state", "finished"],
            ["writer.reason", 2],
            ["stages", {}],
            ["stages.0.stage", "finished"],
            ["stages.0.reason", null],
        ];
        for (const [path, value] of malformed) {
            const copy = structuredClone(valid) as Record<string, any>;
            const keys = path.split(".");
            const parent = keys.slice(0, -1).reduce((node, key) => node[key], copy.memory);
            parent[keys.at(-1)!] = value;
            expect(parseContextReport(copy), path).toBeNull();
        }
    });

    it("accepts a stored report as written, with or without its optional parts", () => {
        const stored = JSON.parse(JSON.stringify(report()));
        expect(parseContextReport(stored)).toBe(stored);
        expect(parseContextReport(stored)).toEqual(report());
        const minimal = changed((copy) => {
            delete copy.trim;
            delete copy.memory;
            delete copy.lore.rejected;
        });
        expect(parseContextReport(minimal)).toBe(minimal);
        expect(parseContextReport(changed((copy) => delete copy.trim.replyPrefix))).not.toBeNull();
        expect(parseContextReport(changed((copy) => delete copy.memory.budget))).not.toBeNull();
        // HypaV3's meter fields; `summarized` up to the 4 messages left out (12 − 8), `prepared` up to
        // the 8 kept.
        const meter = { summarized: 4, prepared: 8, reserved: 200, summarizeIn: 600, lookaheadIn: 450 };
        expect(parseContextReport(changed((copy) => Object.assign(copy.memory, meter)))).not.toBeNull();
        // Only `adjustment` is signed.
        expect(parseContextReport(changed((copy) => (copy.adjustment = -640)))).not.toBeNull();
        expect(parseContextReport(changed((copy) => (copy.sections = [])))).not.toBeNull();
        expect(parseContextReport(changed((copy) => (copy.trim.queue = [])))).not.toBeNull();
    });

    it("reads old data, other shapes, and bad numbers as no report", () => {
        expect(parseContextReport(undefined)).toBeNull();
        expect(parseContextReport(null)).toBeNull();
        expect(parseContextReport("report")).toBeNull();
        expect(parseContextReport([])).toBeNull();
        expect(parseContextReport({})).toBeNull();
        expect(parseContextReport(changed((copy) => (copy.v = 2)))).toBeNull();
        expect(parseContextReport(changed((copy) => delete copy.history))).toBeNull();
        expect(parseContextReport(changed((copy) => delete copy.lore))).toBeNull();
        expect(parseContextReport(changed((copy) => delete copy.historyDigest))).toBeNull();
        expect(parseContextReport(changed((copy) => (copy.tokenScope = 7)))).toBeNull();
        expect(parseContextReport(changed((copy) => (copy.attributionExact = "yes")))).toBeNull();
        expect(parseContextReport(changed((copy) => (copy.input = "640")))).toBeNull();
        expect(parseContextReport(changed((copy) => (copy.maxContext = null)))).toBeNull();
        expect(parseContextReport(changed((copy) => (copy.history.kept = -1)))).toBeNull();
        expect(parseContextReport(changed((copy) => (copy.lore.budget = -1)))).toBeNull();
        expect(parseContextReport(changed((copy) => (copy.trim.headroom = -1)))).toBeNull();
        expect(parseContextReport(changed((copy) => delete copy.trim.perMessage))).toBeNull();
        // Non-finite numbers do not survive JSON; a live object can still carry them.
        const live = report();
        live.input = Number.NaN;
        expect(parseContextReport(live)).toBeNull();
        const infinite = report();
        infinite.history.droppedTokens = Number.POSITIVE_INFINITY;
        expect(parseContextReport(infinite)).toBeNull();
    });

    it("refuses bad sections: an unknown kind, a repeated kind, a negative count, a hole", () => {
        expect(parseContextReport(changed((copy) => (copy.sections[0].kind = "footer")))).toBeNull();
        expect(parseContextReport(changed((copy) => (copy.sections[1].kind = "main")))).toBeNull();
        expect(parseContextReport(changed((copy) => (copy.sections[0].tokens = -1)))).toBeNull();
        expect(parseContextReport(changed((copy) => copy.sections.push({ kind: "history" })))).toBeNull();
        expect(parseContextReport(changed((copy) => (copy.sections = {})))).toBeNull();
        const sparse = report() as unknown as { sections: unknown[] };
        sparse.sections = [{ kind: "main", tokens: 1 }, , { kind: "plain", tokens: 2 }];
        expect(parseContextReport(sparse)).toBeNull();
    });

    it("accepts reports with or without lore cache counts and rejects malformed cache data", () => {
        const legacy = report();
        expect(parseContextReport(legacy)).toEqual(legacy);
        const cache = { mode: "split", card: 25, retained: 0, tail: 40 };
        const stored = (fields: object) => ({ ...legacy, lore: { ...legacy.lore, cache: { ...cache, ...fields } } });
        expect(parseContextReport(stored({}))).toEqual(stored({}));
        const rebuilt = stored({ mode: "snapshot", retained: 10, reason: "expired" });
        expect(parseContextReport(rebuilt)).toEqual(rebuilt);
        for (const invalid of [
            { mode: "unknown" },
            { card: -1 },
            { retained: Number.NaN },
            { tail: Infinity },
            { reason: "unknown" },
        ]) {
            expect(parseContextReport(stored(invalid)), Object.keys(invalid)[0]).toBeNull();
        }
    });

    it("accepts a Structured Memory report with or without its dynamic token count and refuses one that is no count", () => {
        const stored = (fields: object) => ({
            ...report(),
            memory: { kind: "structuredMemory", tokens: 40, coverage: "covered", ...fields },
        });
        for (const fields of [{}, { dynamic: 0 }, { dynamic: 25 }]) {
            expect(parseContextReport(stored(fields)), JSON.stringify(fields)).toEqual(stored(fields));
        }
        for (const dynamic of [-1, Number.NaN, Infinity, "25", null]) {
            expect(parseContextReport(stored({ dynamic })), String(dynamic)).toBeNull();
        }
    });

    it("accepts legacy reports without memory.placement and validates placement actions, reasons, staged, and midTermIncluded", () => {
        const stored = (placement?: unknown) => ({
            ...report(),
            memory: {
                kind: "structuredMemory" as const,
                tokens: 40,
                coverage: "covered" as const,
                ...(placement !== undefined ? { placement } : {}),
            },
        });
        expect(parseContextReport(stored())).toEqual(stored());
        for (const valid of [
            { action: "initial", midTermIncluded: true },
            { action: "reused", midTermIncluded: false },
            { action: "reused", staged: true, midTermIncluded: true },
            { action: "rebuilt", reason: "longTerm_changed", midTermIncluded: true },
            { action: "rebuilt", reason: "longTerm_flush" },
            { action: "rebuilt", reason: "flow_high_water" },
            { action: "rebuilt", reason: "budget_pressure" },
            { action: "rebuilt", reason: "ttl_expired", midTermIncluded: false },
            { action: "rebuilt", reason: "forced" },
            { action: "none", midTermIncluded: false },
            { action: "unsplit" },
            { action: "unknown" },
        ]) {
            expect(parseContextReport(stored(valid)), JSON.stringify(valid)).toEqual(stored(valid));
        }
        for (const invalid of [
            null,
            "reused",
            {},
            { action: "bogus" },
            { action: "rebuilt" },
            { action: "rebuilt", reason: "midTerm_changed" },
            { action: "reused", reason: "longTerm_changed" },
            { action: "initial", staged: true },
            { action: "reused", staged: "yes" },
            { action: "none", midTermIncluded: "no" },
        ]) {
            expect(parseContextReport(stored(invalid)), JSON.stringify(invalid)).toBeNull();
        }
    });

    it("accepts a report with or without the dynamic section and refuses malformed section data", () => {
        const usage = { patches: 2, itemChanges: 1, baseTokens: 80, patchTokens: 30, staleTokens: 5 };
        const stored = (fields: object) => ({ ...report(), dynamicSection: { action: "append", ...usage, ...fields } });
        for (const valid of [
            {},
            { action: "reuse" },
            { action: "compose", reason: "initial" },
            { action: "rebuild", reason: "prefixChanged", before: usage },
            { action: "rebuild", reason: "expired", reached: ["expired", "patchCount"], before: usage },
            { action: "rebuild", reason: "compact", requested: "now", before: usage },
            { action: "rebuild", reason: "compact", requested: "expiry", before: usage },
        ]) {
            expect(parseContextReport(stored(valid)), JSON.stringify(valid)).toEqual(stored(valid));
        }
        for (const invalid of [
            { action: "rebuilt" },
            { action: "rebuild" },
            { action: "rebuild", reason: "unknown" },
            { reason: "expired" },
            { action: "rebuild", reason: "expired", reached: ["compact"] },
            { patches: -1 },
            { staleTokens: undefined },
            { action: "rebuild", reason: "compact", before: { ...usage, baseTokens: Number.NaN } },
            { action: "rebuild", reason: "compact", requested: "later" },
            { action: "rebuild", reason: "patchCount", requested: "now" },
        ]) {
            expect(parseContextReport(stored(invalid)), JSON.stringify(invalid)).toBeNull();
        }
    });

    it("accepts the section's later fields when valid and refuses any that is malformed", () => {
        const usage = { patches: 2, itemChanges: 1, baseTokens: 80, patchTokens: 30, staleTokens: 5 };
        const policy = { patchCount: 20, itemChanges: null, stalePercent: 20, patchTokens: null, onCacheExpiry: true };
        const later = {
            loreTokens: 40,
            offLoreTokens: 6,
            changedMost: [
                { owner: "memory", item: 3 },
                { owner: "lore", item: 1 },
            ],
            policy,
        };
        const stored = (fields: object) => ({
            ...report(),
            dynamicSection: { action: "append", ...usage, ...later, cacheTtlMs: 0, sentAt: 1_000, ...fields },
        });
        for (const valid of [{}, { changedMost: [] }, { policy: { ...policy, stalePercent: 100 } }]) {
            expect(parseContextReport(stored(valid)), JSON.stringify(valid)).toEqual(stored(valid));
        }
        for (const invalid of [
            { loreTokens: -1 },
            { offLoreTokens: "6" },
            { changedMost: ["memory"] },
            { changedMost: [{ owner: "thread", item: 1 }] },
            { changedMost: [{ owner: "memory", item: 0 }] },
            { changedMost: [{ owner: "memory", item: 1.5 }] },
            { changedMost: "memory" },
            { policy: { ...policy, patchCount: 0 } },
            { policy: { ...policy, stalePercent: 101 } },
            { policy: { ...policy, onCacheExpiry: undefined } },
            { cacheTtlMs: Number.POSITIVE_INFINITY },
            { sentAt: -5 },
        ]) {
            expect(parseContextReport(stored(invalid)), JSON.stringify(invalid)).toBeNull();
        }
    });

    it("gives the dynamic card's figures, each part once, unknown where the report does not say", () => {
        const section: ContextDynamicSection = {
            action: "reuse",
            patches: 0,
            itemChanges: 0,
            baseTokens: 9,
            patchTokens: 0,
            staleTokens: 0,
        };
        const of = (fields: Partial<ContextReport>): ContextReport => ({ ...report(), ...fields });
        const lore = (tail: number) => ({
            ...report().lore,
            cache: { mode: "split" as const, card: 10, retained: 0, tail },
        });
        expect(dynamicSlotFigures(report())).toBeNull();
        expect(dynamicSlotFigures(of({ lore: lore(30) }))).toEqual({ lore: 30, memory: 0, total: 30 });
        expect(
            dynamicSlotFigures(
                of({
                    lore: lore(30),
                    memory: { kind: "structuredMemory", tokens: 90, dynamic: 50, coverage: "covered" },
                }),
            ),
        ).toEqual({ lore: 30, memory: 50, total: 80 });
        expect(
            dynamicSlotFigures(
                of({ lore: lore(30), memory: { kind: "structuredMemory", tokens: 90, coverage: "covered" } }),
            ),
        ).toEqual({ lore: 30, memory: null, total: null });
        expect(dynamicSlotFigures(of({ dynamicSection: section }))).toEqual({
            lore: 0,
            memory: 0,
            total: 0,
            section,
        });
    });

    it("refuses a bad rejected lore list: not a list, too long, a bad name or count, a hole", () => {
        expect(parseContextReport(changed((copy) => (copy.lore.rejected = "Far kingdom")))).toBeNull();
        expect(parseContextReport(changed((copy) => (copy.lore.rejected[0].name = 7)))).toBeNull();
        expect(parseContextReport(changed((copy) => (copy.lore.rejected[0].tokens = -1)))).toBeNull();
        expect(parseContextReport(changed((copy) => (copy.lore.rejected[0].name = "n".repeat(81))))).toBeNull();
        // The name limit counts code points: 80 astral characters are 160 code units.
        expect(parseContextReport(changed((copy) => (copy.lore.rejected[0].name = "😀".repeat(80))))).not.toBeNull();
        expect(
            parseContextReport(
                changed((copy) => (copy.lore.rejected = Array.from({ length: 9 }, () => ({ name: "e", tokens: 1 })))),
            ),
        ).toBeNull();
        const sparse = report();
        (sparse.lore.rejected as unknown[]) = [{ name: "a", tokens: 1 }, ,];
        expect(parseContextReport(sparse)).toBeNull();
    });

    it("refuses a bad trim ledger, reply prefix, or memory block", () => {
        expect(parseContextReport(changed((copy) => (copy.trim = null)))).toBeNull();
        expect(parseContextReport(changed((copy) => (copy.trim.queue = "none")))).toBeNull();
        expect(parseContextReport(changed((copy) => (copy.trim.queue[0].kind = "greeting")))).toBeNull();
        expect(parseContextReport(changed((copy) => (copy.trim.queue[0].user = 1)))).toBeNull();
        expect(parseContextReport(changed((copy) => (copy.trim.queue[2].tokens = -30)))).toBeNull();
        expect(
            parseContextReport(
                changed((copy) => {
                    copy.trim.queue = Array.from({ length: 9 }, () => ({ tokens: 1, kind: "message", user: false }));
                }),
            ),
        ).toBeNull();
        const sparseQueue = report();
        (sparseQueue.trim!.queue as unknown[]) = [{ tokens: 1, kind: "message", user: false }, ,];
        expect(parseContextReport(sparseQueue)).toBeNull();
        expect(parseContextReport(changed((copy) => (copy.trim.replyPrefix = "m9")))).toBeNull();
        expect(parseContextReport(changed((copy) => delete copy.trim.replyPrefix.messageId))).toBeNull();
        expect(parseContextReport(changed((copy) => (copy.trim.replyPrefix.tokens = -1)))).toBeNull();
        expect(parseContextReport(changed((copy) => (copy.memory.kind = "supaMemory")))).toBeNull();
        expect(parseContextReport(changed((copy) => (copy.memory.coverage = "full")))).toBeNull();
        expect(parseContextReport(changed((copy) => (copy.memory.tokens = -1)))).toBeNull();
        expect(parseContextReport(changed((copy) => (copy.memory.budget = "200")))).toBeNull();
        expect(parseContextReport(changed((copy) => (copy.memory = [])))).toBeNull();
        expect(parseContextReport(changed((copy) => (copy.memory.summarized = 5)))).toBeNull();
        expect(parseContextReport(changed((copy) => (copy.memory.summarized = 1.5)))).toBeNull();
        expect(parseContextReport(changed((copy) => (copy.memory.prepared = 9)))).toBeNull();
        expect(parseContextReport(changed((copy) => (copy.memory.prepared = 0.5)))).toBeNull();
        expect(parseContextReport(changed((copy) => (copy.memory.reserved = -1)))).toBeNull();
        expect(parseContextReport(changed((copy) => (copy.memory.summarizeIn = "600")))).toBeNull();
        expect(parseContextReport(changed((copy) => (copy.memory.lookaheadIn = Number.NaN)))).toBeNull();
    });
});

describe("eligibleHistory and historyDigest", () => {
    const base = [
        message("g", "char", "Hello"),
        message("u1", "user", "hi"),
        message("c1", "char", "how are you"),
        message("u2", "user", "fine"),
    ];

    it("preserves exact unpadded base-36 digests for fixed histories", () => {
        // Computed with the original historyDigest/hashString at HEAD.
        expect(historyDigest([])).toBe("m22j75kgwk");
        expect(historyDigest([message("u1", "user", "안녕하세요 😀"), message("c1", "char", "Hello, world!")])).toBe(
            "28an220jilt",
        );
    });

    it("reads back to the last allBefore message, skipping disabled ones", () => {
        expect(eligibleHistory(base)).toEqual({ messages: base, reset: false });
        const cut = [base[0], message("u1", "user", "hi", "allBefore"), base[2], message("u2", "user", "fine", true)];
        expect(eligibleHistory(cut)).toEqual({ messages: [cut[2]], reset: true });
        expect(eligibleHistory([])).toEqual({ messages: [], reset: false });
    });

    it("keeps the original messages in order after the last reset and leaves the input unchanged", () => {
        const allDisabled = [message("a", "user", "1", true), message("b", "char", "2", true)];
        expect(eligibleHistory(allDisabled)).toEqual({ messages: [], reset: false });

        const multiReset = [
            message("m0", "user", "before first cut"),
            message("r1", "char", "cut 1", "allBefore"),
            message("m1", "user", "between cuts"),
            message("r2", "char", "cut 2", "allBefore"),
            message("m2", "user", "kept first"),
            message("d1", "char", "skipped", true),
            message("m3", "char", "kept second"),
        ];
        const snapshot = structuredClone(multiReset);
        const kept = [multiReset[4], multiReset[6]];
        const cutResult = eligibleHistory(multiReset);
        expect(cutResult.reset).toBe(true);
        expect(cutResult.messages).toHaveLength(kept.length);
        for (const [i, entry] of kept.entries()) expect(cutResult.messages[i]).toBe(entry);
        expect(multiReset).toEqual(snapshot);

        const fullResult = eligibleHistory(base);
        expect(fullResult.reset).toBe(false);
        expect(fullResult.messages).toHaveLength(base.length);
        for (const [i, entry] of base.entries()) expect(fullResult.messages[i]).toBe(entry);
    });

    it("avoids quadratic copying when prepending history entries", () => {
        const history = Array.from({ length: 64 }, (_, i) => message(String(i), "user", "hi"));
        // Count elements moved by prepends during selection. A single bulk prepend is fine.
        const prepend = Array.prototype.unshift;
        let shifted = 0;
        const spy = vi.spyOn(Array.prototype, "unshift").mockImplementation(function (this: unknown[], ...items) {
            shifted += this.length;
            return prepend.apply(this, items);
        });
        try {
            eligibleHistory(history);
        } finally {
            spy.mockRestore();
        }
        expect(shifted).toBeLessThanOrEqual(history.length);
    });

    it("is stable for equal histories and changes on an edit, a deletion, or a disabled flag", () => {
        const digest = historyDigest(base);
        expect(digest).toMatch(/^[0-9a-z]+$/);
        expect(historyDigest(base.map((entry) => ({ ...entry })))).toBe(digest);
        expect(historyDigest([...base.slice(0, 3), message("u2", "user", "fine!")])).not.toBe(digest);
        expect(historyDigest(base.slice(0, 3))).not.toBe(digest);
        expect(historyDigest([...base.slice(0, 2), message("c1", "user", "how are you"), base[3]])).not.toBe(digest);
        expect(historyDigest([...base.slice(0, 3), message("u2", "user", "fine", true)])).not.toBe(digest);
        // A disabled message is not read, so its text does not matter.
        const withDisabled = [...base, message("x", "user", "ignored", true)];
        expect(historyDigest(withDisabled)).toBe(historyDigest([...base, message("x", "user", "other", true)]));
        expect(historyDigest(withDisabled)).toBe(historyDigest(base));
    });

    it("tells a cut history from the same messages without the cut", () => {
        const [first, ...rest] = base;
        expect(historyDigest([message(first.chatId!, first.role, first.data, "allBefore"), ...rest])).not.toBe(
            historyDigest(rest),
        );
        // The cut message's own text is not read.
        expect(historyDigest([message("g", "char", "A", "allBefore"), ...rest])).toBe(
            historyDigest([message("g", "char", "B", "allBefore"), ...rest]),
        );
    });
});

describe("the meter helpers", () => {
    it.each(["toolSchemas", "interceptions"] as const)(
        "counts %s as fixed usage without adding them to message input",
        (kind) => {
            const stored = { ...report(), [kind]: 120 };
            expect(fixedShare(stored)).toBeCloseTo((200 + 100 + 120) / (1000 - 100), 10);
            expect(fixedShare({ ...stored, toolSchemas: 120, interceptions: 30 })).toBeCloseTo(450 / 900, 10);
            expect(fixedShare(report())).toBeCloseTo(300 / 900, 10);
        },
    );

    it("turnCount reads user turns or every kept message", () => {
        expect(turnCount(report(), "user")).toEqual({ kept: 4, total: 6 });
        expect(turnCount(report(), "message")).toEqual({ kept: 8, total: 12 });
    });

    it("fixedShare is the fixed sections over the prompt budget, without history, memory, or the adjustment", () => {
        // (200 + 100) / (1000 − 100)
        expect(fixedShare(report())).toBeCloseTo(300 / 900, 10);
        const big = report();
        big.sections = [{ kind: "main", tokens: 2000 }];
        expect(fixedShare(big)).toBe(1);
        const none = report();
        none.sections = [];
        expect(fixedShare(none)).toBe(0);
        const noBudget = report();
        noBudget.maxResponse = 1000;
        expect(fixedShare(noBudget)).toBe(1);
    });

    it("displacement pops the queue only past the headroom, in the loop's order", () => {
        const r = report();
        // Within the headroom, and exactly at it: nothing is dropped.
        expect(displacement(r, 0)).toEqual({ messages: 0, userMessages: 0 });
        expect(displacement(r, 20)).toEqual({ messages: 0, userMessages: 0 });
        // One token over: the example goes, which is not a message.
        expect(displacement(r, 21)).toEqual({ messages: 0, userMessages: 0 });
        // Past the example and the marker (15 + 21 = 36 over 20): still no message.
        expect(displacement(r, 56)).toEqual({ messages: 0, userMessages: 0 });
        // One more: the user message goes.
        expect(displacement(r, 57)).toEqual({ messages: 1, userMessages: 1 });
        // Exactly the whole queue (20 + 15 + 21 + 30 + 25 = 111): both messages, still a known answer.
        expect(displacement(r, 111)).toEqual({ messages: 2, userMessages: 1 });
        expect(displacement(r, 112)).toBe("beyondQueue");
        const empty = report();
        empty.trim!.queue = [];
        expect(displacement(empty, 20)).toEqual({ messages: 0, userMessages: 0 });
        expect(displacement(empty, 21)).toBe("beyondQueue");
    });

    it("displacement is unavailable without a trim ledger (memory on)", () => {
        const memoryOnly = report();
        delete memoryOnly.trim;
        expect(displacement(memoryOnly, 0)).toBe("unavailable");
    });
});

describe("reportedLoreRejections", () => {
    it("keeps the first 8 entries and shortens a long name to 80 code points with an ellipsis", () => {
        const rejected = Array.from({ length: 10 }, (_, i) => ({ name: `entry ${i}`, tokens: i }));
        rejected[0].name = "😀".repeat(81);
        rejected[1].name = "n".repeat(80);
        const kept = reportedLoreRejections(rejected);
        expect(kept.map((entry) => entry.tokens)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
        expect(kept[0].name).toBe("😀".repeat(79) + "…");
        expect(kept[1].name).toBe("n".repeat(80));
        expect(parseContextReport({ ...report(), lore: { ...report().lore, rejected: kept } })).not.toBeNull();
    });
});

describe("reportedMemoryExclusions", () => {
    it("keeps 32 exclusions with on-hold after never and ahead of budget", () => {
        const budget: ContextMemoryExcluded[] = Array.from({ length: 30 }, (_, i) => ({
            id: `event${i}`,
            kind: "event",
            lane: "events",
            reason: "budget",
        }));
        const kept = reportedMemoryExclusions([
            { id: "absent", kind: "thread", lane: "threads", reason: "not-relevant" },
            ...budget,
            { id: "promise", kind: "thread", lane: "threads", reason: "on-hold" },
            { id: "secret", kind: "page", lane: "pages", reason: "never" },
            { id: "old", kind: "event", lane: "events", reason: "stale" },
        ]);
        expect(kept).toHaveLength(32);
        expect(kept.map(({ reason }) => reason)).toEqual(["stale", "never", "on-hold", ...Array(29).fill("budget")]);
    });
});

it("preserves the four stale reasons in a send manifest and rejects an unknown reason", () => {
    const stored = report();
    stored.memory = {
        kind: "structuredMemory",
        tokens: 0,
        coverage: "gap",
        items: [],
        excluded: ["changed", "missing", "inserted", "moved"].map((staleReason, i) => ({
            id: `e${i}`,
            kind: "event",
            lane: "events",
            reason: "stale",
            staleReason,
        })) as NonNullable<ContextReport["memory"]>["excluded"],
    };
    expect(parseContextReport(JSON.parse(JSON.stringify(stored)))).toEqual(stored);
    const unknown = JSON.parse(JSON.stringify(stored));
    unknown.memory.excluded[0].staleReason = "silently-accepted";
    expect(parseContextReport(unknown)).toBeNull();
});
