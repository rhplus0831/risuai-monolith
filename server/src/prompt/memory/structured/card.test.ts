// @vitest-environment node
import { describe, expect, it } from "vitest";
import { MEMORY_GREETING_EVIDENCE_ID } from "../../../../../shared/structuredMemory.ts";
import type { MemoryTokenizer } from "../host.ts";
import {
    buildMemoryCard,
    countCardLanes,
    eventLine,
    evidenceLine,
    flowEventLine,
    flowLine,
    itemFragmentTag,
    itemTag,
    pageLine,
    preflightMemoryCard,
    pruneCardEvidence,
    stripCardItemTags,
    threadLine,
} from "./card.ts";
import type { Lane, LaneCandidate } from "./lanes.ts";
import { withSectionLines } from "./pages.ts";

const candidate = (lane: LaneCandidate["lane"], id: string, line: string, order = 0): LaneCandidate => ({
    lane,
    id,
    line,
    order,
    kind: lane === "threads" ? "thread" : lane === "evidence" ? "evidence" : "event",
    reason: "selected",
    score: 1,
});

async function spentCard(...args: Parameters<typeof buildMemoryCard>) {
    const card = await buildMemoryCard(...args);
    if (card.type !== "card") throw new Error("The required lane refused");
    return card;
}

describe("structured memory card", () => {
    const rule =
        "These records are authoritative for the past, and the scene for the present; recent messages win over both.";
    const storyDate = { year: 2025, month: 4, day: 3 };
    const anchor = "Story date at the newest record: 2025-04-03.";
    const characters: MemoryTokenizer = { tokenizeChat: async ({ content }) => content.length };

    it("submits every lane and plain form before any count resolves and keeps the same card in any completion order", async () => {
        const scene = "[m:scene] At the gate";
        const newestTitle = "[m:flow:new] Promise";
        const olderTitle = "[m:flow:old] Arrival";
        const newestPlain = "[m:flow:new] Promise: Return tomorrow.";
        const newestKeyed = `${newestPlain} "I will return." (Ben)`;
        const older = "[m:flow:old] Arrival: Reached the gate.";
        const page = "[m:Ada] Ada knows the way";
        const later = "[m:later] Lantern lit";
        const earlier = "[m:earlier] Bridge crossed";
        const large = "[m:large] A long detour";
        const quote = '[m:quote] user: "Wait here."';
        const thread = "[m:promise] Await Ben's return";
        // Headers are free. The 18-token budget admits every small item, with the
        // newest flow entry plain (3 instead of 8); the 30-token detour cannot fit.
        const costs = new Map(
            [
                [scene, 2],
                [newestTitle, 1],
                [olderTitle, 1],
                [newestKeyed, 8],
                [newestPlain, 3],
                [older, 2],
                [page, 2],
                [later, 2],
                [earlier, 2],
                [large, 30],
                [quote, 2],
                [thread, 3],
            ].map(([line, cost]) => [stripCardItemTags(line as string), cost as number]),
        );
        const lanes: Lane<LaneCandidate>[] = [
            { lane: "required", target: 2, items: [{ ...candidate("required", "scene", scene), kind: "page" }] },
            {
                lane: "flow",
                target: 5,
                items: [candidate("flow", "new", newestTitle, 2), candidate("flow", "old", olderTitle, 1)],
                flow: {
                    timeline: true,
                    titles: 0,
                    full: [
                        {
                            ...candidate("flow", "new", newestKeyed, 2),
                            reason: "timeline",
                            plain: { line: newestPlain },
                        },
                        { ...candidate("flow", "old", older, 1), reason: "timeline" },
                    ],
                },
            },
            { lane: "pages", target: 2, items: [{ ...candidate("pages", "Ada", page), kind: "page" }] },
            {
                lane: "events",
                target: 4,
                items: [
                    candidate("events", "later", later, 2),
                    candidate("events", "earlier", earlier, 1),
                    candidate("events", "large", large),
                ],
            },
            { lane: "evidence", target: 2, items: [candidate("evidence", "quote", quote)] },
            { lane: "threads", target: 3, items: [candidate("threads", "promise", thread)] },
        ];
        const expected = {
            type: "card",
            stable: `${rule}\n\nCurrent facts:\n${scene}\n\nRecent events (oldest first; the last ones may already be in the messages below):\n${older}\n${newestPlain}`,
            volatile: `Related pages:\n${page}\n\nEarlier events:\n${earlier}\n${later}\n\nOriginal messages:\n${quote}\n\nOpen threads:\n${thread}`,
            tokens: 18,
            hasPrefixItems: false,
            items: [
                { id: "scene", kind: "page", lane: "required", reason: "selected", tokens: 2, verified: false },
                { id: "new", kind: "event", lane: "flow", reason: "timeline", tokens: 3, verified: false },
                { id: "old", kind: "event", lane: "flow", reason: "timeline", tokens: 2, verified: false },
                { id: "Ada", kind: "page", lane: "pages", reason: "selected", tokens: 2, verified: false },
                { id: "later", kind: "event", lane: "events", reason: "selected", tokens: 2, verified: false },
                { id: "earlier", kind: "event", lane: "events", reason: "selected", tokens: 2, verified: false },
                { id: "quote", kind: "evidence", lane: "evidence", reason: "selected", tokens: 2, verified: false },
                { id: "promise", kind: "thread", lane: "threads", reason: "selected", tokens: 3, verified: false },
            ],
            excluded: [{ id: "large", kind: "event", lane: "events", reason: "budget" }],
            spend: [
                { lane: "required", target: 2, spent: 2 },
                { lane: "flow", target: 5, spent: 5 },
                { lane: "pages", target: 2, spent: 2 },
                { lane: "events", target: 4, spent: 4 },
                { lane: "evidence", target: 2, spent: 2 },
                { lane: "threads", target: 3, spent: 3 },
            ],
        };
        const lines = [...costs.keys()];
        for (const completionOrder of [lines, lines.toReversed(), [...lines.slice(6), ...lines.slice(0, 6)]]) {
            const pending = new Map<string, () => void>();
            const submitted: string[] = [];
            const building = buildMemoryCard(
                {
                    tokenizeChat: ({ content }) => {
                        if (costs.has(content)) {
                            submitted.push(content);
                            return new Promise<number>((resolve) =>
                                pending.set(content, () => resolve(costs.get(content)!)),
                            );
                        }
                        return Promise.resolve(
                            content.split("\n").reduce((sum, line) => sum + (costs.get(line) ?? 0), 0),
                        );
                    },
                },
                { maximum: 18, lanes },
            );
            // No count has been released: this is submission concurrency, not a speed assertion.
            expect(submitted.toSorted()).toEqual(lines.toSorted());
            for (const line of completionOrder) {
                pending.get(line)!();
                await Promise.resolve();
            }
            expect(await building).toEqual(expected);
        }
    });

    it("preserves character slots in admitted manifest items without copying section text", async () => {
        const card = await spentCard(
            { tokenizeChat: async () => 1 },
            {
                maximum: 100,
                lanes: [
                    {
                        lane: "pages",
                        target: 100,
                        items: [
                            {
                                ...candidate("pages", "Ada", "[m:Ada] Ada | currentState: Waiting at the gate"),
                                kind: "page",
                                slots: { included: ["currentState"], omitted: { inventory: "cold" } },
                            },
                        ],
                    },
                ],
            },
        );
        expect(card.items).toEqual([
            {
                id: "Ada",
                kind: "page",
                lane: "pages",
                reason: "selected",
                tokens: 1,
                verified: false,
                slots: { included: ["currentState"], omitted: { inventory: "cold" } },
            },
        ]);
    });

    it("joins distance and story text in full lines and gives title lines only the distance", () => {
        for (const { text, label, prefix, titlePrefix } of [
            {
                text: "3월 17일 저녁",
                label: "2 weeks ago",
                prefix: "(2 weeks ago, 3월 17일 저녁) ",
                titlePrefix: "(2 weeks ago) ",
            },
            { text: "", label: "2 months ago", prefix: "(2 months ago) ", titlePrefix: "(2 months ago) " },
            { text: "3월 17일 저녁", label: undefined, prefix: "(3월 17일 저녁) ", titlePrefix: "" },
            { text: "", label: undefined, prefix: "", titlePrefix: "" },
        ]) {
            const event = { id: "event", title: "title", summary: "summary", storyTime: { text }, keyLines: [] };
            expect(eventLine(event, label)).toBe(`[m:event] ${prefix}title: summary`);
            expect(flowEventLine(event, 12, label)).toBe(`[m:flow:event] Turn 12: ${prefix}title: summary`);
            expect(flowLine(event, 154, label)).toBe(`[m:flow:event] Turn 154: ${titlePrefix}title`);
        }
    });

    it("puts the formatted story anchor at the end of volatile, leaving stable unchanged", async () => {
        const eventsBlock = "Earlier events:\n[m:event] title: summary";
        for (const [date, volatile] of [
            [storyDate, `${eventsBlock}\n\n${anchor}`],
            [{ month: 10, day: 15 }, `${eventsBlock}\n\nStory date at the newest record: 10-15.`],
            [undefined, eventsBlock],
        ] as const) {
            const card = await spentCard(characters, {
                maximum: 10000,
                storyDate: date,
                lanes: [
                    { lane: "events", target: 1000, items: [candidate("events", "event", "[m:event] title: summary")] },
                ],
            });
            expect(card.stable).toBe(rule);
            expect(card.volatile).toBe(volatile);
            expect(card.tokens).toBe(stripCardItemTags(rule).length + stripCardItemTags(volatile).length);
        }
    });

    it("charges the anchor before admitting optional items so a smaller fitting item survives", async () => {
        // Frame: rule 2 + anchor 5 + events heading 1. Only the 3-token item fits in 11.
        // Omitting the anchor during admission picks the 8-token item, which the final trim must discard.
        const costs = new Map([
            [rule, 2],
            [anchor, 5],
            ["Earlier events:", 1],
            ["large", 8],
            ["small", 3],
        ]);
        const card = await spentCard(
            {
                tokenizeChat: async ({ content }) =>
                    content.split("\n").reduce((sum, line) => sum + (costs.get(line) ?? 0), 0),
            },
            {
                maximum: 11,
                storyDate,
                lanes: [
                    {
                        lane: "events",
                        target: 100,
                        items: [
                            candidate("events", "large", "[m:large] large"),
                            candidate("events", "small", "[m:small] small"),
                        ],
                    },
                ],
            },
        );
        expect(card.items.map(({ id }) => id)).toEqual(["small"]);
        expect(card.tokens).toBe(11);
        expect(card.stable).toBe(rule);
        expect(card.volatile).toBe(`Earlier events:\n[m:small] small\n\n${anchor}`);
    });

    it("counts the anchor in preflight's optional frame before allowing embeddings", async () => {
        const lanes: Lane<LaneCandidate>[] = [{ lane: "events", target: 1000, items: [] }];
        const maximum = rule.length + `Earlier events:\n\n${anchor}`.length;
        expect(await preflightMemoryCard(characters, { maximum, lanes, storyDate })).toEqual({
            type: "ready",
            embeddings: false,
        });
        expect(await preflightMemoryCard(characters, { maximum: maximum + 1, lanes, storyDate })).toEqual({
            type: "ready",
            embeddings: true,
        });
        expect(await preflightMemoryCard(characters, { maximum, lanes })).toEqual({ type: "ready", embeddings: true });
    });

    const datedEvent = (id: string, text: string, order = 0): LaneCandidate =>
        candidate("events", id, `[m:${id}] ${text}`, order);

    it("admits two dated events at exact fit with one anchor in the volatile card", async () => {
        const earlier = datedEvent("old", "(2025-04-01) Bridge crossing");
        const newer = datedEvent("new", "(2025-04-03) Lantern lit", 1);
        const stable = "";
        const volatile = `${rule}\n\nEarlier events:\n${earlier.line}\n${newer.line}\n\n${anchor}`;
        const maximum = stripCardItemTags(volatile).length;
        const options = {
            storyDate,
            useDynamicSlot: true,
            lanes: [{ lane: "events", target: maximum, items: [earlier, newer] }] satisfies Lane<LaneCandidate>[],
        };
        const exact = await spentCard(characters, { ...options, maximum });
        expect(exact.items.map(({ id }) => id)).toEqual(["old", "new"]);
        expect(exact).toMatchObject({ stable, volatile, tokens: maximum });

        const tight = await spentCard(characters, { ...options, maximum: maximum - 1 });
        expect(tight.items.map(({ id }) => id)).toEqual(["old"]);
        expect(tight.volatile).toBe(`${rule}\n\nEarlier events:\n${earlier.line}\n\n${anchor}`);
    });

    it("admits a smaller undated event while retaining the single volatile story anchor", async () => {
        const dated = datedEvent("old", "(2025-04-01) At the bridge, the party waited for the next crossing");
        const undated = candidate("events", "undated", "[m:undated] The path to the east gate was clear.", 1);
        const stable = "";
        const volatile = `${rule}\n\nEarlier events:\n${undated.line}\n\n${anchor}`;
        const maximum = stripCardItemTags(volatile).length;
        const card = await spentCard(characters, {
            maximum,
            storyDate,
            useDynamicSlot: true,
            lanes: [{ lane: "events", target: maximum, items: [dated, undated] }],
        });
        expect(card.items.map(({ id }) => id)).toEqual(["undated"]);
        expect(card).toMatchObject({ stable, volatile, tokens: maximum });
    });

    it.each([
        { scenario: "without a story date", date: undefined, apart: true },
        { scenario: "with joined placement", date: storyDate, apart: false },
    ])("keeps stable anchor-free $scenario", async ({ date, apart }) => {
        const event = datedEvent("old", "(2025-04-01) Bridge crossing");
        const card = await spentCard(characters, {
            maximum: 1000,
            storyDate: date,
            useDynamicSlot: apart,
            lanes: [{ lane: "events", target: 1000, items: [event] }],
        });
        expect(card.stable).toBe(apart ? "" : rule);
        expect(card.volatile).toBe(
            apart
                ? date
                    ? `${rule}\n\nEarlier events:\n${event.line}\n\n${anchor}`
                    : `${rule}\n\nEarlier events:\n${event.line}`
                : date
                  ? `Earlier events:\n${event.line}\n\n${anchor}`
                  : `Earlier events:\n${event.line}`,
        );
    });

    it.each([false, true])(
        "agrees with preflight on required overflow and exact fit with volatile placement=%s",
        async (useDynamicSlot) => {
            const line = "[m:scene] At the gate";
            const strippedLine = stripCardItemTags(line);
            const lanes: Lane<LaneCandidate>[] = [
                {
                    lane: "required",
                    target: strippedLine.length,
                    items: [{ ...candidate("required", "scene", line), kind: "page" }],
                },
            ];
            const stable = useDynamicSlot ? "" : `${rule}\n\nCurrent facts:\n${line}`;
            const volatile = useDynamicSlot ? `${rule}\n\nCurrent facts:\n${line}\n\n${anchor}` : anchor;
            const tokens = stripCardItemTags(stable).length + stripCardItemTags(volatile).length;
            const maximum = tokens - 1;
            const refusal = {
                type: "requiredOverLimit",
                tokens,
                limit: maximum,
                pages: [{ id: "scene", tokens: strippedLine.length }],
            };
            const options = { lanes, storyDate, useDynamicSlot };
            expect(await buildMemoryCard(characters, { ...options, maximum })).toEqual(refusal);
            expect(await preflightMemoryCard(characters, { ...options, maximum })).toEqual(refusal);
            const exact = await spentCard(characters, { ...options, maximum: tokens });
            expect(exact.stable).toBe(stable);
            expect(exact.volatile).toBe(volatile);
            expect(exact.tokens).toBe(tokens);
            expect(await preflightMemoryCard(characters, { ...options, maximum: tokens })).toEqual({
                type: "ready",
                embeddings: false,
            });
            expect((await buildMemoryCard(characters, { maximum, lanes })).type).toBe("card");
        },
    );

    it("keeps stable empty when no longTerm items exist and delivers the rule header once in volatile", async () => {
        const lanes = ["required", "flow", "pages", "events", "evidence", "threads"] as const;
        for (const turn of [1, 2]) {
            const card = await spentCard(characters, {
                maximum: 10000,
                useDynamicSlot: true,
                storyDate: { year: 2025, month: 4, day: turn },
                lanes: lanes.map((lane) => ({
                    lane,
                    target: 1000,
                    items: [candidate(lane, lane, `[m:${lane}] ${lane} turn ${turn}`)],
                })),
            });
            expect(card.stable).toBe("");
            expect(card.volatile.startsWith(`${rule}\n\n`)).toBe(true);
            expect(card.volatile).toContain(`Story date at the newest record: 2025-04-0${turn}.`);
            expect(card.volatile.match(/Story date at the newest record:/g)).toHaveLength(1);
            for (const lane of lanes) expect(card.volatile).toContain(`${lane} turn ${turn}`);
            expect(card.tokens).toBe(stripCardItemTags(card.stable).length + stripCardItemTags(card.volatile).length);
        }
    });

    it("keeps a dated card empty and free when no item is admitted", async () => {
        for (const items of [[], [candidate("events", "event", "[m:event] title: summary")]]) {
            const card = await spentCard(characters, {
                maximum: 1,
                storyDate,
                lanes: [{ lane: "events", target: 1000, items }],
            });
            expect(card).toMatchObject({ stable: "", volatile: "", tokens: 0, items: [] });
        }
    });

    it("renders chronological full flow lines with story time, summaries and the supplied key lines", async () => {
        const older = {
            id: "gate",
            title: "Gate opened",
            summary: "Ada unlocked the gate.",
            storyTime: { text: "Dawn" },
            keyLines: [],
        };
        const newest = {
            id: "promise",
            title: "Promise",
            summary: "Ben agreed to return.",
            storyTime: { text: "Noon" },
            keyLines: [
                { speaker: "Ben", text: "I will return." },
                { speaker: "", text: "Before sunset." },
            ],
        };
        const full = [
            { ...candidate("flow", "promise", flowEventLine(newest, 2), 2), reason: "timeline" },
            { ...candidate("flow", "gate", flowEventLine(older, 3), 1), reason: "timeline" },
        ];
        const card = await spentCard(
            { tokenizeChat: async ({ content }) => content.length },
            {
                maximum: 10000,
                lanes: [
                    {
                        lane: "flow",
                        target: 1500,
                        items: [
                            candidate("flow", "promise", flowLine(newest, 2), 2),
                            candidate("flow", "gate", flowLine(older, 3), 1),
                        ],
                        flow: { timeline: true, titles: 0, full },
                    },
                ],
            },
        );
        expect(card.stable).toBe(
            [
                "These records are authoritative for the past, and the scene for the present; recent messages win over both.",
                "",
                "Recent events (oldest first; the last ones may already be in the messages below):",
                "[m:flow:gate] Turn 3: (Dawn) Gate opened: Ada unlocked the gate.",
                '[m:flow:promise] Turn 2: (Noon) Promise: Ben agreed to return. "I will return." (Ben) "Before sunset."',
            ].join("\n"),
        );
        expect(card.volatile).toBe("");
        expect(card.items.map(({ id, reason }) => [id, reason])).toEqual([
            ["promise", "timeline"],
            ["gate", "timeline"],
        ]);
    });

    it("counts optional plain forms once and keeps fitting key lines on the card", async () => {
        const newestTitle = "[m:flow:newest] 2 turns ago: Promise";
        const olderTitle = "[m:flow:older] 3 turns ago: Arrival";
        const newestPlain = "[m:flow:newest] 2 turns ago: (Noon) Promise: Return tomorrow.";
        const newestKeyed = `${newestPlain} "I will return." (Ben)`;
        const older = "[m:flow:older] 3 turns ago: (Dawn) Arrival: Reached the gate.";
        const costs = new Map(
            [
                [newestTitle, 1],
                [olderTitle, 1],
                [newestPlain, 3],
                [newestKeyed, 9],
                [older, 2],
            ].map(([line, cost]) => [stripCardItemTags(line as string), cost as number]),
        );
        for (const { maximum, newestLine, newestTokens } of [
            { maximum: 5, newestLine: newestPlain, newestTokens: 3 },
            { maximum: 11, newestLine: newestKeyed, newestTokens: 9 },
        ]) {
            const countedLines: string[] = [];
            const card = await spentCard(
                {
                    tokenizeChat: async ({ content }) => {
                        if (costs.has(content)) countedLines.push(content);
                        // Headers cost zero; rendered parts cost the sum of their whole lines.
                        return content.split("\n").reduce((sum, line) => sum + (costs.get(line) ?? 0), 0);
                    },
                },
                {
                    maximum,
                    lanes: [
                        {
                            lane: "flow",
                            target: maximum,
                            items: [
                                candidate("flow", "newest", newestTitle, 2),
                                candidate("flow", "older", olderTitle, 1),
                            ],
                            flow: {
                                timeline: true,
                                titles: 0,
                                full: [
                                    {
                                        ...candidate("flow", "newest", newestKeyed, 2),
                                        reason: "timeline",
                                        plain: { line: newestPlain },
                                    },
                                    { ...candidate("flow", "older", older, 1), reason: "timeline" },
                                ],
                            },
                        },
                    ],
                },
            );
            expect(card.stable).toBe(
                [
                    "These records are authoritative for the past, and the scene for the present; recent messages win over both.",
                    "",
                    "Recent events (oldest first; the last ones may already be in the messages below):",
                    older,
                    newestLine,
                ].join("\n"),
            );
            expect(card.volatile).toBe("");
            expect(card.items.map(({ id, reason, tokens }) => [id, reason, tokens])).toEqual([
                ["newest", "timeline", newestTokens],
                ["older", "timeline", 2],
            ]);
            expect(card.tokens).toBe(maximum);
            expect(card.excluded).toEqual([]);
            expect(countedLines.toSorted()).toEqual([...costs.keys()].toSorted());
        }
    });

    it("renders an event loaded without story time or key lines as its title and summary", () => {
        // A snapshot's row is checked by its columns, so its record can lack both.
        const loaded = { id: "gate", title: "Gate opened", summary: "Ada unlocked the gate." } as Parameters<
            typeof eventLine
        >[0];
        expect(eventLine(loaded)).toBe("[m:gate] Gate opened: Ada unlocked the gate.");
        expect(flowEventLine(loaded, 1)).toBe("[m:flow:gate] Turn 1: Gate opened: Ada unlocked the gate.");
    });

    it("keeps the title-only heading, exact legacy text and last-admitted trimming when the flow target is zero", async () => {
        const titles = [
            { ...candidate("flow", "newest", "[m:flow:newest] 2 turns ago: Promise", 2), reason: "recent" },
            { ...candidate("flow", "older", "[m:flow:older] 3 turns ago: Arrival", 1), reason: "recent" },
        ];
        const lane: Lane<LaneCandidate> = {
            lane: "flow",
            target: Number.MAX_SAFE_INTEGER,
            items: titles,
            flow: { timeline: false, titles: 2, full: [] },
        };
        // Two titles cost 70 when rendered, one costs 25; individually each costs one.
        const tokenizer: MemoryTokenizer = {
            tokenizeChat: async ({ content }) => {
                if (content === "") return 0;
                if (!content.includes("\n") && content.includes("turns ago:")) return 1;
                const itemCount = content.split("\n").filter((line) => line.includes("turns ago:")).length;
                return 10 + 15 * itemCount ** 2;
            },
        };
        for (const maximum of [70, 40, 5]) {
            const card = await spentCard(tokenizer, { maximum, lanes: [lane] });
            expect(card).toEqual(
                await spentCard(tokenizer, {
                    maximum,
                    lanes: [{ lane: "flow", target: Number.MAX_SAFE_INTEGER, items: titles }],
                }),
            );
            const lines =
                maximum === 70
                    ? ["[m:flow:older] 3 turns ago: Arrival", "[m:flow:newest] 2 turns ago: Promise"]
                    : maximum === 40
                      ? ["[m:flow:newest] 2 turns ago: Promise"]
                      : [];
            expect(card.stable).toBe(
                lines.length
                    ? [
                          "These records are authoritative for the past, and the scene for the present; recent messages win over both.",
                          "",
                          "Recent events:",
                          ...lines,
                      ].join("\n")
                    : "",
            );
            expect(card.volatile).toBe("");
            expect(card.tokens).toBe(maximum === 70 ? 70 : maximum === 40 ? 25 : 0);
            expect(card.spend).toEqual([{ lane: "flow", target: Number.MAX_SAFE_INTEGER, spent: lines.length }]);
            expect(card.items.map(({ id, reason }) => [id, reason])).toEqual(
                maximum === 70
                    ? [
                          ["newest", "recent"],
                          ["older", "recent"],
                      ]
                    : maximum === 40
                      ? [["newest", "recent"]]
                      : [],
            );
            expect(card.excluded).toEqual(
                maximum === 70
                    ? []
                    : maximum === 40
                      ? [{ id: "older", lane: "flow", kind: "event", reason: "budget" }]
                      : ["newest", "older"].map((id) => ({ id, lane: "flow", kind: "event", reason: "budget" })),
            );
        }
    });

    it("trims an evidence excerpt before the full flow line that satisfies its event requirement", async () => {
        const full = {
            ...candidate("flow", "promise", "[m:flow:promise] 2 turns ago: (Noon) Promise: Return tomorrow"),
            reason: "timeline",
        };
        const lanes: Lane<LaneCandidate>[] = [
            {
                lane: "flow",
                target: 4,
                items: [candidate("flow", "promise", "[m:flow:promise] 2 turns ago: Promise")],
                flow: { timeline: true, titles: 0, full: [full] },
            },
            {
                lane: "evidence",
                target: 2,
                items: [
                    {
                        ...candidate("evidence", "source", '[m:source] user: "Return tomorrow"'),
                        reason: "eventSource",
                        requires: "events:promise",
                    },
                ],
            },
        ];
        // Admission costs 4 + 2, but rendering costs ten for each nonempty part.
        const tokenizer: MemoryTokenizer = {
            tokenizeChat: async ({ content }) => {
                if (content === "") return 0;
                if (!content.includes("\n") && !content.startsWith(rule) && !content.endsWith(":")) {
                    return content.includes("turns ago:") ? 4 : 2;
                }
                const hasItem = content
                    .split("\n")
                    .some((line) => line.includes("turns ago:") || line.startsWith("user:"));
                return hasItem ? 10 : 0;
            },
        };
        const roomy = await spentCard(tokenizer, { maximum: 20, lanes });
        expect(roomy.items.map(({ lane, id }) => [lane, id])).toEqual([
            ["flow", "promise"],
            ["evidence", "source"],
        ]);
        const tight = await spentCard(tokenizer, { maximum: 10, lanes });
        expect(tight.items.map(({ lane, id, reason }) => [lane, id, reason])).toEqual([
            ["flow", "promise", "timeline"],
        ]);
        expect(tight.stable).toContain(full.line);
        expect(tight.volatile).toBe("");
        expect(tight.excluded).toEqual([{ id: "source", kind: "evidence", lane: "evidence", reason: "budget" }]);
        expect(tight.tokens).toBe(10);
    });

    it("trims a promoted extension line before core titles and evidence without admitting its late source", async () => {
        const newest = {
            ...candidate("flow", "newest", "[m:flow:newest] 2 turns ago: (Noon) Promise: Return tomorrow", 2),
            reason: "timeline",
        };
        const extension = {
            ...candidate("flow", "extension", "[m:flow:extension] 3 turns ago: (Dawn) Arrival: Reached the gate", 1),
            reason: "timeline",
        };
        const lanes: Lane<LaneCandidate>[] = [
            {
                lane: "flow",
                target: 4,
                items: [
                    { ...candidate("flow", "raw", "[m:flow:raw] 1 turn ago: Still here", 3), reason: "recent" },
                    candidate("flow", "newest", "[m:flow:newest] 2 turns ago: Promise", 2),
                    candidate("flow", "extension", "[m:flow:extension] 3 turns ago: Arrival", 1),
                ],
                flow: { timeline: true, titles: 2, full: [newest, extension] },
            },
            {
                lane: "evidence",
                target: 4,
                items: ["newest", "extension"].map((id) => ({
                    ...candidate("evidence", `source-${id}`, `[m:source-${id}] user: "Original ${id}"`),
                    reason: "eventSource",
                    requires: `events:${id}`,
                })),
            },
        ];
        const tokenizer: MemoryTokenizer = {
            tokenizeChat: async ({ content }) => {
                if (content === "") return 0;
                const isItemLine = (line: string) => line.includes("turn") || line.startsWith("user:");
                if (!content.includes("\n") && isItemLine(content)) {
                    return content.includes("turns ago: (") ? 4 : content.startsWith("user:") ? 2 : 1;
                }
                const itemCount = content.split("\n").filter(isItemLine).length;
                return 2 + 4 * itemCount ** 2;
            },
        };
        const roomy = await spentCard(tokenizer, { maximum: 44, lanes });
        expect(roomy.items.map(({ id }) => id)).toEqual(["newest", "raw", "source-newest", "extension"]);
        expect(roomy.excluded).toEqual([
            { id: "source-extension", kind: "evidence", lane: "evidence", reason: "budget" },
        ]);
        // Three stable lines cost 38 and evidence costs 6. Removing the last admission leaves 18 + 6.
        const tight = await spentCard(tokenizer, { maximum: 35, lanes });
        expect(tight.items.map(({ id, reason }) => [id, reason])).toEqual([
            ["newest", "timeline"],
            ["raw", "recent"],
            ["source-newest", "eventSource"],
        ]);
        expect(tight.excluded).toEqual([
            { id: "source-extension", kind: "evidence", lane: "evidence", reason: "budget" },
            { id: "extension", kind: "event", lane: "flow", reason: "budget" },
        ]);
        expect(tight.stable).toContain(newest.line);
        expect(tight.stable).not.toContain("Arrival");
        expect(tight.volatile).toContain('[m:source-newest] user: "Original newest"');
        expect(tight.tokens).toBe(24);
    });

    const pageItem = (lane: "required" | "pages", id: string, body: string): LaneCandidate => ({
        ...candidate(lane, id, `[m:${id}] ${body}`),
        kind: "page",
    });

    it("refuses the entire required lane above its cap and names every page", async () => {
        const required = [
            pageItem("required", "scene", "At the gate"),
            pageItem("required", "charter", "Keep the promise"),
        ];
        const tokens = required.reduce((sum, { line }) => sum + stripCardItemTags(line).length, 0);
        const result = await buildMemoryCard(
            { tokenizeChat: async ({ content }) => content.length },
            {
                maximum: 10000,
                lanes: [{ lane: "required", target: tokens - 1, items: required }],
            },
        );
        expect(result).toEqual({
            type: "requiredOverLimit",
            tokens,
            limit: tokens - 1,
            pages: [
                { id: "scene", tokens: "At the gate".length },
                { id: "charter", tokens: "Keep the promise".length },
            ],
        });
        const exact = await spentCard(
            { tokenizeChat: async ({ content }) => content.length },
            {
                maximum: 10000,
                lanes: [{ lane: "required", target: tokens, items: required }],
            },
        );
        expect(exact.items.map(({ id }) => id)).toEqual(["scene", "charter"]);
    });

    it("refuses required pages that fit their cap but exceed the memory maximum with the card frame", async () => {
        // Required lines cost 10 each; their rendered card, including its header, costs 25.
        const tokenizer = {
            tokenizeChat: async ({ content }: { content: string }) => {
                if (content === "") return 0;
                return content.includes("\n") || content.startsWith(rule) ? 25 : 10;
            },
        };
        const lanes: Lane<LaneCandidate>[] = [
            {
                lane: "required",
                target: 20,
                items: [pageItem("required", "scene", "Dawn"), pageItem("required", "charter", "Be kind")],
            },
        ];
        expect(await buildMemoryCard(tokenizer, { maximum: 24, lanes })).toEqual({
            type: "requiredOverLimit",
            tokens: 25,
            limit: 24,
            pages: [
                { id: "scene", tokens: 10 },
                { id: "charter", tokens: 10 },
            ],
        });
        const exact = await spentCard(tokenizer, { maximum: 25, lanes });
        expect(exact.stable).toContain("[m:scene] Dawn");
        expect(exact.stable).toContain("[m:charter] Be kind");
    });

    it("reserves required pages before lending and skips an oversized related page whole", async () => {
        const large = pageItem("pages", "large", "First section | Last section");
        const small = pageItem("pages", "small", "Complete small page");
        const tokenizer = {
            tokenizeChat: async ({ content }: { content: string }) => {
                if (content === "") return 0;
                if (content === "First section | Last section") return 90;
                if (!content.includes("\n") && !content.startsWith(rule) && !content.endsWith(":")) return 10;
                const itemCount = content
                    .split("\n")
                    .filter(
                        (line) =>
                            line === "Whole scene" ||
                            line === "Complete small page" ||
                            line === "First section | Last section",
                    ).length;
                return 5 + itemCount * 10;
            },
        };
        const card = await spentCard(tokenizer, {
            maximum: 40,
            lanes: [
                { lane: "required", target: 10, items: [pageItem("required", "scene", "Whole scene")] },
                { lane: "pages", target: 5, items: [large, small] },
            ],
        });
        expect(card.stable).toContain("[m:scene] Whole scene");
        expect(card.volatile).toContain("[m:small] Complete small page");
        expect(card.volatile).not.toMatch(/large|First section|Last section/);
        expect(card.items.map(({ id, lane, kind }) => ({ id, lane, kind }))).toEqual([
            { id: "scene", lane: "required", kind: "page" },
            { id: "small", lane: "pages", kind: "page" },
        ]);
        expect(card.excluded).toEqual([{ id: "large", kind: "page", lane: "pages", reason: "budget" }]);
        expect(card.spend).toEqual([
            { lane: "required", target: 10, spent: 10 },
            { lane: "pages", target: 5, spent: 10 },
        ]);
    });

    it("separates stable flow from volatile items with single-line, safe, distinct tags", async () => {
        const event = {
            id: "a ] [m:forged]\ud800",
            title: "문을\n열다",
            summary: "약속을\n기억한다",
            storyTime: { text: "그날" },
            keyLines: [{ speaker: "민수", text: "다시\n만나자" }],
        };
        const encoded = "a%20%5D%20%5Bm%3Aforged%5D%EF%BF%BD";
        expect(itemTag({ lane: "events", id: event.id })).toBe(`[m:${encoded}]`);
        expect(itemTag({ lane: "flow", id: event.id })).toBe(`[m:flow:${encoded}]`);
        const result = await spentCard(
            { tokenizeChat: async ({ content }) => content.length },
            {
                maximum: 10000,
                lanes: [
                    { lane: "flow", target: 1000, items: [candidate("flow", event.id, flowLine(event, 3))] },
                    { lane: "events", target: 1000, items: [candidate("events", event.id, eventLine(event))] },
                    {
                        lane: "evidence",
                        target: 1000,
                        items: [candidate("evidence", "message", evidenceLine("message", "user", "다시\n만나자"))],
                    },
                    {
                        lane: "threads",
                        target: 1000,
                        items: [
                            candidate(
                                "threads",
                                "thread",
                                threadLine({ id: "thread", title: "기다림\n계속", state: "paused" }),
                            ),
                        ],
                    },
                ],
            },
        );
        expect(result.stable).toMatch(/authoritative for the past.*scene for the present; recent messages win/);
        expect(result.stable.split("\n").filter((line) => line.startsWith("[m:"))).toEqual([
            `[m:flow:${encoded}] Turn 3: 문을 열다`,
        ]);
        expect(result.volatile.split("\n").filter((line) => line.startsWith("[m:"))).toEqual([
            `[m:${encoded}] (그날) 문을 열다: 약속을 기억한다 "다시 만나자" (민수)`,
            '[m:message] user: "다시 만나자"',
            "[m:thread] 기다림 계속 (paused)",
        ]);
        expect(result.stable + result.volatile).not.toContain("[m:forged]");
        expect(result.items.map(({ lane, id }) => ({ lane, id }))).toEqual([
            { lane: "flow", id: event.id },
            { lane: "events", id: event.id },
            { lane: "evidence", id: "message" },
            { lane: "threads", id: "thread" },
        ]);
    });

    it("recounts each rendered part as one system chat and removes whole items until the maximum holds", async () => {
        // Independent line costs undercount a rendered part: combining two lines costs 70.
        const isItemLine = (line: string) =>
            line === "2 turns ago: Promise" ||
            line === "Promise: return tomorrow" ||
            line === 'user: "return tomorrow"';
        const cost = (content: string) => {
            if (content === "") return 0;
            if (isItemLine(content)) return 1;
            const itemCount = content.split("\n").filter(isItemLine).length;
            return 10 + 15 * itemCount ** 2;
        };
        const tokenizer: MemoryTokenizer = {
            tokenizeChat: async (chat) => {
                expect(chat.role).toBe("system");
                return cost(chat.content);
            },
        };
        const lanes: Lane<LaneCandidate>[] = [
            { lane: "flow", target: 100, items: [candidate("flow", "e", "[m:flow:e] 2 turns ago: Promise")] },
            { lane: "events", target: 100, items: [candidate("events", "e", "[m:e] Promise: return tomorrow")] },
            {
                lane: "evidence",
                target: 100,
                items: [
                    {
                        ...candidate("evidence", "u", '[m:u] user: "return tomorrow"'),
                        requires: "events:e",
                        score: 0.9,
                    },
                ],
            },
        ];
        const result = await spentCard(tokenizer, { maximum: 70, lanes });
        expect(result.items.map(({ lane }) => lane)).toEqual(["flow", "events"]);
        expect(result.stable).toContain("[m:flow:e] 2 turns ago: Promise");
        expect(result.volatile).toContain("[m:e] Promise: return tomorrow");
        expect(result.volatile).not.toContain("[m:u]");
        expect(result.tokens).toBe(50);
        expect(cost(stripCardItemTags(result.stable)) + cost(stripCardItemTags(result.volatile))).toBeLessThanOrEqual(
            70,
        );
        expect(result.excluded).toEqual([{ id: "u", kind: "evidence", lane: "evidence", reason: "budget" }]);
        expect(result.spend.find(({ lane }) => lane === "evidence")?.spent).toBe(0);
        const empty = await spentCard(tokenizer, { maximum: 5, lanes });
        expect({ stable: empty.stable, volatile: empty.volatile, tokens: empty.tokens, items: empty.items }).toEqual({
            stable: "",
            volatile: "",
            tokens: 0,
            items: [],
        });
    });

    it("renders structured relationships with per-entry disputed markers flattened on a single page line", () => {
        const rendered = pageLine(
            { id: "ada", title: "Ada" },
            {
                present: [],
                sections: [{ heading: "currentState", body: "At the gate", disputed: false }],
                relationships: [
                    { label: "Ben", standing: "Trusted ally" },
                    { label: "Gatekeeper", standing: "Suspects\nhim", disputed: true },
                ],
                knowledge: [{ fact: "The key is silver", stance: "knows" }],
                unaware: [],
            },
        );
        expect(rendered).toBe(
            '[m:ada] Ada | currentState: At the gate | relationships: - Ben: Trusted ally - Gatekeeper (disputed): Suspects him | knows: "The key is silver"',
        );
    });

    it("says each line of an old list section once after it became an entry", () => {
        const goals = [
            "Find the key",
            "Guard the harbor until Ben comes back and the lighthouse burns again",
            // A name that happens to begin its value still names the item.
            "Will: Will return at dawn",
        ];
        const section = {
            heading: "goals",
            body: goals.map((goal) => `- ${goal}`).join("\n"),
            locked: false,
            updatedAt: 1,
            provenance: [],
            sources: [],
        };
        const entries = [
            ...withSectionLines([], [section], () => "goal"),
            { slot: "goals", label: "Ben", text: "Ben", targetTitle: "Captain", disputed: true },
        ];
        const parts = { present: [], sections: [], entries, knowledge: [], unaware: [] };
        expect(pageLine({ id: "ada", title: "Ada" }, parts)).toBe(
            `[m:ada] Ada | goals: ${["Ben (Captain) (disputed)", ...goals].map((goal) => `- ${goal}`).join("; ")}`,
        );
    });

    it("leaves no unhandled rejections when preflight or lane counting is aborted with empty, blank-only, or required lanes", async () => {
        const makeAbortableTokenizer = () => {
            const controller = new AbortController();
            let emptyCalls = 0;
            let nonEmptyCalls = 0;
            const pending: { isEmpty: boolean; reject: (error: Error) => void }[] = [];
            const abortError = () => Object.assign(new Error("aborted"), { name: "AbortError" });
            const abort = () => {
                controller.abort();
                for (const entry of pending.splice(0)) {
                    entry.reject(abortError());
                }
            };
            const tokenizer: MemoryTokenizer = {
                tokenizeChat: ({ content }) => {
                    const isEmpty = content === "";
                    if (isEmpty) emptyCalls++;
                    else nonEmptyCalls++;
                    if (controller.signal.aborted) {
                        return Promise.reject(abortError());
                    }
                    return new Promise<number>((_resolve, reject) => {
                        pending.push({ isEmpty, reject });
                    });
                },
            };
            return {
                tokenizer,
                abort,
                stats: () => ({ emptyCalls, nonEmptyCalls, pendingCount: pending.length }),
            };
        };

        const runWithUnhandledCheck = async (fn: () => Promise<void>) => {
            const unhandled: unknown[] = [];
            const onUnhandled = (reason: unknown) => {
                unhandled.push(reason);
            };
            process.on("unhandledRejection", onUnhandled);
            try {
                await fn();
                // Yield to macrotask queue so Node delivers any orphaned rejection events.
                await new Promise((resolve) => setTimeout(resolve, 0));
                await new Promise((resolve) => setTimeout(resolve, 0));
            } finally {
                process.off("unhandledRejection", onUnhandled);
            }
            return unhandled;
        };

        // Case 1: New chat with no required pages (preflightMemoryCard with required.items = []).
        const emptyRequiredUnhandled = await runWithUnhandledCheck(async () => {
            const { tokenizer, abort, stats } = makeAbortableTokenizer();
            const pendingPreflight = preflightMemoryCard(tokenizer, {
                maximum: 50_000,
                useDynamicSlot: true,
                lanes: [
                    { lane: "required", target: 1500, items: [] },
                    { lane: "events", target: 4000, items: [] },
                ],
            });
            // Let preflight advance past buildMemoryCard(required) into optional frame counting.
            await new Promise((resolve) => setTimeout(resolve, 0));
            expect(stats().nonEmptyCalls).toBeGreaterThan(0);
            expect(stats().emptyCalls).toBe(0);
            abort();
            await expect(pendingPreflight).rejects.toThrow("aborted");
        });
        expect(emptyRequiredUnhandled).toEqual([]);

        // Case 1b: Empty lanes array must not start an overhead call either.
        const emptyLanesUnhandled = await runWithUnhandledCheck(async () => {
            const { tokenizer, abort, stats } = makeAbortableTokenizer();
            expect(await countCardLanes(tokenizer, [])).toEqual([]);
            expect(stats()).toEqual({ emptyCalls: 0, nonEmptyCalls: 0, pendingCount: 0 });
            abort();
        });
        expect(emptyLanesUnhandled).toEqual([]);

        // Case 2: Blank / tag-only candidate lines must not start an orphaned overhead call.
        const blankLinesUnhandled = await runWithUnhandledCheck(async () => {
            const { tokenizer, abort, stats } = makeAbortableTokenizer();
            const lanes: Lane<LaneCandidate>[] = [
                {
                    lane: "required",
                    target: 1500,
                    items: [candidate("required", "blank", ""), candidate("required", "tag-only", "[m:tag-only] ")],
                },
            ];
            const counted = await countCardLanes(tokenizer, lanes);
            expect(counted[0].items.map((item) => item.tokens)).toEqual([0, 0]);
            expect(stats()).toEqual({ emptyCalls: 0, nonEmptyCalls: 0, pendingCount: 0 });
            abort();
        });
        expect(blankLinesUnhandled).toEqual([]);

        // Case 3: Chat with required pages aborted while both line and overhead counts are in flight.
        const withRequiredUnhandled = await runWithUnhandledCheck(async () => {
            const { tokenizer, abort, stats } = makeAbortableTokenizer();
            const pendingPreflight = preflightMemoryCard(tokenizer, {
                maximum: 50_000,
                useDynamicSlot: true,
                lanes: [
                    {
                        lane: "required",
                        target: 1500,
                        items: [candidate("required", "ada", "[m:ada] Ada | identity: Archivist")],
                    },
                    { lane: "events", target: 4000, items: [] },
                ],
            });
            await Promise.resolve();
            expect(stats().nonEmptyCalls).toBe(1);
            expect(stats().emptyCalls).toBe(1);
            abort();
            await expect(pendingPreflight).rejects.toThrow("aborted");
        });
        expect(withRequiredUnhandled).toEqual([]);
    });

    it("prunes dropped evidence lines, spent tokens, exclusions, and empty volatile headers while keeping itemFragments aligned", async () => {
        const splitPage: LaneCandidate = {
            ...candidate("pages", "ada", "[m:ada] Ada"),
            kind: "page",
            fragments: [
                {
                    key: "longTerm",
                    tier: "longTerm",
                    tag: itemFragmentTag({ lane: "pages", id: "ada" }, "longTerm"),
                    slots: ["identity"],
                    line: "[m:ada#longTerm] Ada | identity: Keeper",
                },
                {
                    key: "dynamic",
                    tier: "dynamic",
                    tag: itemFragmentTag({ lane: "pages", id: "ada" }, "dynamic"),
                    slots: ["currentState"],
                    line: "[m:ada#dynamic] Ada | currentState: On watch",
                },
            ],
        };
        const base = await spentCard(characters, {
            maximum: 5000,
            useDynamicSlot: true,
            storyDate,
            lanes: [
                { lane: "pages", target: 2000, items: [splitPage] },
                {
                    lane: "evidence",
                    target: 2000,
                    items: [
                        candidate(
                            "evidence",
                            MEMORY_GREETING_EVIDENCE_ID,
                            evidenceLine(MEMORY_GREETING_EVIDENCE_ID, "char", "Welcome aboard"),
                            0,
                        ),
                        candidate("evidence", "u1", evidenceLine("u1", "user", "First beacon clue"), 1),
                        candidate("evidence", "u2", evidenceLine("u2", "user", "Second beacon clue"), 2),
                    ],
                },
            ],
        });
        const withExcluded = {
            ...base,
            excluded: [
                ...base.excluded,
                { id: "u1", kind: "evidence" as const, lane: "evidence" as const, reason: "budget" as const },
            ],
        };

        const partial = pruneCardEvidence(withExcluded, new Set([MEMORY_GREETING_EVIDENCE_ID, "u1"]), {
            useDynamicSlot: true,
        });
        expect(partial.stable).toBe(withExcluded.stable);
        expect(partial.items.map(({ id }) => id)).toEqual(["ada", "u2"]);
        expect(partial.itemFragments).toHaveLength(2);
        expect(partial.itemFragments?.[0]?.map(({ slots }) => slots)).toEqual([["identity"], ["currentState"]]);
        expect(partial.itemFragments?.[1]).toBeUndefined();
        expect(partial.excluded.some(({ id }) => id === "u1")).toBe(false);
        expect(partial.volatile).toContain('Original messages:\n[m:u2] user: "Second beacon clue"');
        expect(partial.volatile).not.toContain("Welcome aboard");
        expect(partial.volatile).not.toContain("First beacon clue");
        expect(partial.spend.find(({ lane }) => lane === "evidence")?.spent).toBe(
            partial.items.find(({ id }) => id === "u2")!.tokens,
        );

        const withoutEvidence = pruneCardEvidence(partial, new Set(["u2"]), { useDynamicSlot: true });
        expect(withoutEvidence.stable).toBe(withExcluded.stable);
        expect(withoutEvidence.volatile).not.toContain("Original messages:");
        expect(withoutEvidence.volatile).toContain("Ada | currentState: On watch");
        expect(withoutEvidence.volatile).toContain(anchor);
        expect(withoutEvidence.spend.find(({ lane }) => lane === "evidence")?.spent).toBe(0);

        const evidenceOnly = await spentCard(characters, {
            maximum: 5000,
            useDynamicSlot: true,
            storyDate,
            lanes: [
                {
                    lane: "evidence",
                    target: 2000,
                    items: [candidate("evidence", "u1", evidenceLine("u1", "user", "Only excerpt"), 1)],
                },
            ],
        });
        expect(evidenceOnly.volatile).toContain(rule);
        const cleared = pruneCardEvidence(evidenceOnly, new Set(["u1"]), { useDynamicSlot: true });
        expect(cleared.items).toEqual([]);
        expect(cleared.volatile).toBe("");
        expect(cleared.spend.find(({ lane }) => lane === "evidence")?.spent).toBe(0);

        const singleSlotEvidenceOnly = await spentCard(characters, {
            maximum: 5000,
            useDynamicSlot: false,
            storyDate,
            lanes: [
                {
                    lane: "evidence",
                    target: 2000,
                    items: [candidate("evidence", "u1", evidenceLine("u1", "user", "Only excerpt"), 1)],
                },
            ],
        });
        expect(singleSlotEvidenceOnly.stable).toBe(rule);
        const clearedSingleSlot = pruneCardEvidence(singleSlotEvidenceOnly, new Set(["u1"]), {
            useDynamicSlot: false,
        });
        expect(clearedSingleSlot.items).toEqual([]);
        expect(clearedSingleSlot.stable).toBe("");
        expect(clearedSingleSlot.volatile).toBe("");
    });
});
