import { createHash } from "node:crypto";
import {
    allowedEntrySlots,
    type CharacterSectionSlot,
    formatStoryDate,
    itemTag,
    MEMORY_MANIFEST_LANES,
    type MemoryEvent,
    type MemoryKnowledge,
    type MemoryManifestItem,
    type MemoryManifestLane,
    type MemoryPage,
    type MemorySection,
    type MemoryStoryDate,
    type MemoryThread,
    PAGE_SLOT_SCHEMAS,
} from "../../../../../shared/structuredMemory.ts";
import type { MemoryTokenizer } from "../host.ts";
import {
    type ExcludedItem,
    type Lane,
    type LaneCandidate,
    type LaneFragment,
    type LaneItem,
    type LaneSpend,
    type MemoryTier,
    type ReadEntry,
    spendLanes,
} from "./lanes.ts";
import { lineLabel } from "./pages.ts";

/**
 * The memory card: a stable part, an optional mid-term part, and a volatile part, each one text the
 * prompt can place on its own. When `useDynamicSlot` is on, items are placed by their output `tier`:
 * `longTerm` blocks sit in `stable` (omitted when empty so custom `innerFormat` wrappers are never
 * rendered empty), `midTerm` blocks sit in `midTerm` at the start of the template's `dynamic` slot,
 * and `dynamic` items (and items with no explicit tier) go to `volatile` at the end of the `dynamic`
 * slot. `RULE_HEADER` leads whichever populated tier appears first (`stable`, else `midTerm`, else
 * `volatile`). When `useDynamicSlot` is off, required pages and recent flow stay in `stable` and the
 * remaining lanes go to `volatile` (joined into one card by the caller).
 *
 * - Current-point anchor: placed at the end of the volatile part (never in `stable`) when `currentTurn`
 *   and/or `storyDate` is supplied. Each dated event carries its own absolute story date, and flow/event
 *   lines carry stable turn numbers (`Turn N:`).
 * - One line per item, led by a tag a send finds its final entries by, then takes out before the request.
 *   Both flow forms share a tag distinct from the events lane's tag; their reasons distinguish a title
 *   from a full timeline line. A page has one item, including what it knows and does not know.
 * - Flow is rendered by place under a timeline heading when enabled, including summaries and the
 *   newest candidates' key lines. A zero flow target keeps the title-only form and heading.
 * - The card's own words are English, for the model. Field values stay in whatever language the record
 *   was written.
 * - `maximum` bounds both parts counted as one system chat each, wherever the volatile part goes.
 *   A wrapper the prompt puts around the card is not part of it.
 * - The required lane is whole or there is no card: nothing may cut it, so it refuses instead.
 */

export { itemFragmentTag, itemTag } from "../../../../../shared/structuredMemory.ts";
export type { MemoryTier } from "./lanes.ts";

/** Runtime-only fragment metadata for prompt tag verification (not persisted in stored context reports). */
export type MemoryItemFragment = {
    tag: string;
    slots: readonly CharacterSectionSlot[];
};

export type CardParts = { stable: string; midTerm?: string; volatile: string };

/** What the text around the lines depends on: the flow lane's heading and the trailing current-point anchor. */
export type CardFrame = {
    timeline?: boolean;
    storyDate?: MemoryStoryDate;
    currentTurn?: number;
    useDynamicSlot?: boolean;
};
export type CardInput = {
    maximum: number;
    lanes: readonly Lane<LaneCandidate>[];
    storyDate?: MemoryStoryDate;
    currentTurn?: number;
    useDynamicSlot?: boolean;
};

/** The card's answer. `items` are in admission order, none verified yet. */
export type MemoryCard = CardParts & {
    type: "card";
    tokens: number;
    /** True when split placement is enabled and at least one admitted item rendered into `stable` (`longTerm`). */
    hasPrefixItems: boolean;
    /** True when split placement is enabled and at least one admitted item rendered into `stable` (`longTerm`). */
    hasLongTermItems?: boolean;
    /** True when split placement is enabled and at least one admitted item rendered into `midTerm`. */
    hasMidTermItems?: boolean;
    items: MemoryManifestItem[];
    /** Runtime-only fragment metadata parallel to `items` when split items are present. */
    itemFragments?: readonly (readonly MemoryItemFragment[] | undefined)[];
    excluded: ExcludedItem[];
    spend: LaneSpend[];
    /**
     * Runtime-only, with split placement: the admitted items behind `items`, in admission order, whose
     * dynamic part `dynamicItems.ts` turns into the dynamic section's items.
     */
    admitted?: readonly LaneItem[];
};

/** The required lane over what it may take: each page's tokens, what the lane needs, and that limit. */
export type RequiredOverLimit = {
    type: "requiredOverLimit";
    pages: { id: string; tokens: number }[];
    tokens: number;
    limit: number;
};

/** A knowledge item on a page's line. `privateTo` is a secret's knowers by title, the holder first. */
export type PageKnowledge = Pick<MemoryKnowledge, "fact"> & {
    stance: MemoryKnowledge["stance"] | "common";
    privateTo?: readonly string[];
};

export type PageLineEntry = { slot: string; label: string; text: string; targetTitle?: string; disputed?: boolean };

export type PageLineRelationship = { label: string; standing: string; disputed?: boolean };

/** What a page's line says after its title, in this order. */
export type PageLineParts = {
    /** The scene's attendance, by title. */
    present: readonly string[];
    sections: readonly Pick<MemorySection, "heading" | "body" | "disputed">[];
    relationships?: readonly PageLineRelationship[];
    entries?: readonly PageLineEntry[];
    knowledge: readonly PageKnowledge[];
    /** The secrets of others that a character does not know. */
    unaware: readonly string[];
};

export const RULE_HEADER =
    "These records are authoritative for the past, and the scene for the present; recent messages win over both.";

/** Each lane's part and heading. `MEMORY_MANIFEST_LANES` orders the lanes within a part. */
export const CARD_LANES: Record<MemoryManifestLane, { part: keyof CardParts; heading: string }> = {
    required: { part: "stable", heading: "Current facts:" },
    flow: { part: "stable", heading: "Recent events:" },
    pages: { part: "volatile", heading: "Related pages:" },
    events: { part: "volatile", heading: "Earlier events:" },
    evidence: { part: "volatile", heading: "Original messages:" },
    threads: { part: "volatile", heading: "Open threads:" },
};
const TIMELINE_HEADING = "Recent events (oldest first; the last ones may already be in the messages below):";

/** The heading of what is semi-stable about a character: relationships, goals, inventory and open continuity. */
export const ONGOING_HEADING = "Ongoing details:";

/** Tier-specific headings when `useDynamicSlot` splits records into `longTerm`, `midTerm`, and `dynamic`. */
const TIER_LANE_HEADINGS: Record<MemoryTier, Partial<Record<MemoryManifestLane, string>>> = {
    longTerm: {
        required: "Current facts:",
        pages: "Character profiles:",
    },
    midTerm: {
        required: ONGOING_HEADING,
        pages: ONGOING_HEADING,
    },
    dynamic: {
        required: "Current facts:",
        pages: "Related pages:",
    },
};

/** Canonical codepoint order for deterministic prompt rendering across locales and runtimes. */
const byCodePoint = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Trailing anchor line naming the current turn and/or newest recorded story date. */
export function anchorLine(storyDate?: MemoryStoryDate, currentTurn?: number): string | undefined {
    if (currentTurn !== undefined && storyDate) {
        return `Current point: Turn ${currentTurn}; story date ${formatStoryDate(storyDate)}.`;
    }
    if (storyDate) {
        return `Story date at the newest record: ${formatStoryDate(storyDate)}.`;
    }
    if (currentTurn !== undefined) {
        return `Current point: Turn ${currentTurn}.`;
    }
    return undefined;
}

/** Normalize record text before comparison and rendering; whitespace differences do not make a distinct fact. */
export const flattened = (text: string) => text.replace(/\s+/g, " ").trim();

/** `body` flattened to one line behind the tag, added after so an id is never altered. */
const taggedLine = (item: Pick<LaneItem, "lane" | "id">, body: string) => `${itemTag(item)} ${flattened(body)}`;

/** A flow title with its stable turn number and, when dated, its absolute story date. */
export function flowLine({ id, title }: Pick<MemoryEvent, "id" | "title">, turn: number, dateLabel?: string): string {
    const date = flattened(dateLabel ?? "");
    return taggedLine({ lane: "flow", id }, `Turn ${turn}: ${date ? `(${date}) ` : ""}${flattened(title)}`);
}

/**
 * The shared body of a full event, with its supplied key lines. Its parenthesis holds `dateLabel`
 * (the event's absolute story date) and its story time text, deduplicated when the text already starts
 * with the date. An event loaded from a snapshot may lack story time or key lines (`checkMemoryRow`
 * checks a row's columns, not its record's shape), which reads as none.
 */
function eventBody(
    { storyTime, title, summary, keyLines }: Pick<MemoryEvent, "storyTime" | "title" | "summary" | "keyLines">,
    dateLabel?: string,
): string {
    const date = flattened(dateLabel ?? "");
    const text = flattened(storyTime?.text ?? "");
    const time =
        date && text && (text === date || text.startsWith(date)) ? text : [date, text].filter(Boolean).join(", ");
    const lines = (keyLines ?? []).map(({ text: quote, speaker }) => {
        const said = flattened(speaker);
        return ` "${flattened(quote)}"${said && ` (${said})`}`;
    });
    return `${time && `(${time}) `}${flattened(title)}: ${flattened(summary)}${lines.join("")}`;
}

/** An event whole: its optional turn marker, story date and time, title and summary, then its key lines. */
export function eventLine(
    event: Pick<MemoryEvent, "id" | "storyTime" | "title" | "summary" | "keyLines">,
    dateLabel?: string,
    turn?: number,
): string {
    const body = eventBody(event, dateLabel);
    return taggedLine({ lane: "events", id: event.id }, turn !== undefined ? `Turn ${turn}: ${body}` : body);
}

/** A full timeline line with the flow tag and stable turn number. */
export function flowEventLine(
    event: Pick<MemoryEvent, "id" | "storyTime" | "title" | "summary" | "keyLines">,
    turn: number,
    dateLabel?: string,
): string {
    return taggedLine({ lane: "flow", id: event.id }, `Turn ${turn}: ${eventBody(event, dateLabel)}`);
}

/** An excerpt of the message `id`. */
export function evidenceLine(id: string, role: ReadEntry["role"], excerpt: string): string {
    return taggedLine({ lane: "evidence", id }, `${role === "user" ? "user" : "character"}: "${flattened(excerpt)}"`);
}

/** A thread with its state, so a paused one reads as paused. */
export function threadLine({ id, title, state }: Pick<MemoryThread, "id" | "title" | "state">): string {
    return taggedLine({ lane: "threads", id }, `${flattened(title)} (${state})`);
}

/** What a page's subject knows, or a common fact, naming who shares a secret. */
export function knowledgeClause({ fact, stance, privateTo = [] }: PageKnowledge): string {
    const cleanFact = flattened(fact);
    const holder = privateTo.length > 0 ? flattened(privateTo[0]) : "";
    const others =
        privateTo.length > 1
            ? [
                  ...new Set(
                      privateTo
                          .slice(1)
                          .map(flattened)
                          .filter((name) => name !== "" && name !== holder),
                  ),
              ].sort(byCodePoint)
            : [];
    const also = others.length > 0 ? `, also known to ${others.join(", ")}` : "";
    return `${stance === "common" ? "fact" : stance}: "${cleanFact}"${holder === "" ? "" : ` (private to ${holder}${also})`}`;
}

/** A relationship by its target, saying so when its standing holds two values. */
export const relationshipClause = ({ label, standing, disputed }: PageLineRelationship) =>
    `${label}${disputed ? " (disputed)" : ""}: ${standing}`;

/**
 * A list item by its label and, when that names something else, its target page. A label that only repeats
 * the text or, as an old line's does, its beginning is left out.
 */
export const entryClause = ({ label, text, targetTitle, disputed }: Omit<PageLineEntry, "slot">) => {
    const target = targetTitle && targetTitle.toLowerCase() !== label.toLowerCase() ? ` (${targetTitle})` : "";
    const marks = `${target}${disputed ? " (disputed)" : ""}`;
    return label === text || label === lineLabel(text) ? `${text}${marks}` : `${label}${marks}: ${text}`;
};

const slotRank = (order: readonly string[] | undefined, name: string): number => {
    if (!order) return Number.MAX_SAFE_INTEGER;
    const index = order.indexOf(name);
    return index === -1 ? Number.MAX_SAFE_INTEGER : index;
};

/**
 * A page on one line, in either lane, whose tags are the same. A disputed section says so, since its body
 * holds two values. Bodies are whole, with whitespace collapsed to one line. Sub-clauses are normalized
 * and sorted canonically so identical record sets render byte-identically regardless of input ordering
 * or whitespace.
 */
export function pageLine(
    { id, title, type }: Pick<MemoryPage, "id" | "title"> & Partial<Pick<MemoryPage, "type">>,
    { present, sections, relationships, entries = [], knowledge, unaware }: PageLineParts,
    options?: { tag?: string },
): string {
    const sortedPresent = [...new Set(present.map(flattened).filter(Boolean))].sort(byCodePoint);

    const schema = type !== undefined ? PAGE_SLOT_SCHEMAS[type] : undefined;
    const proseOrder = schema && !schema.freeHeadings ? schema.prose : undefined;
    const sortedSections = sections
        .map(({ heading, body, disputed }) => ({
            heading: flattened(heading),
            body: flattened(body),
            disputed: !!disputed,
        }))
        .toSorted(
            (a, b) =>
                slotRank(proseOrder, a.heading) - slotRank(proseOrder, b.heading) ||
                byCodePoint(a.heading, b.heading) ||
                byCodePoint(a.body, b.body) ||
                Number(a.disputed) - Number(b.disputed),
        );

    const sortedRelationships = (relationships ?? [])
        .map(({ label, standing, disputed }) => ({
            label: flattened(label),
            standing: flattened(standing),
            disputed: !!disputed,
        }))
        .toSorted(
            (a, b) =>
                byCodePoint(a.label, b.label) ||
                byCodePoint(a.standing, b.standing) ||
                Number(a.disputed) - Number(b.disputed),
        );

    const normalizedEntries = entries.map(({ slot, label, text, targetTitle, disputed }) => ({
        slot: flattened(slot),
        label: flattened(label),
        text: flattened(text),
        targetTitle: targetTitle !== undefined ? flattened(targetTitle) : "",
        disputed: !!disputed,
    }));
    const entryOrder = type !== undefined ? allowedEntrySlots(type) : undefined;
    const slots = [...new Set(normalizedEntries.map(({ slot }) => slot))].sort(
        (a, b) => slotRank(entryOrder, a) - slotRank(entryOrder, b) || byCodePoint(a, b),
    );
    const entryClauses = slots.map(
        (slot) =>
            `${slot}: ${normalizedEntries
                .filter((entry) => entry.slot === slot)
                .toSorted(
                    (a, b) =>
                        byCodePoint(a.label, b.label) ||
                        byCodePoint(a.targetTitle, b.targetTitle) ||
                        byCodePoint(a.text, b.text) ||
                        Number(a.disputed) - Number(b.disputed),
                )
                .map((entry) => `- ${entryClause(entry)}`)
                .join("; ")}`,
    );

    const sortedKnowledge = knowledge
        .map(({ fact, stance, privateTo }) => {
            const cleanFact = flattened(fact);
            if (!privateTo || privateTo.length === 0) {
                return { fact: cleanFact, stance };
            }
            const holder = flattened(privateTo[0]);
            const others = [
                ...new Set(
                    privateTo
                        .slice(1)
                        .map(flattened)
                        .filter((name) => name !== "" && name !== holder),
                ),
            ].sort(byCodePoint);
            return {
                fact: cleanFact,
                stance,
                ...(holder !== "" ? { privateTo: [holder, ...others] } : {}),
            };
        })
        .toSorted(
            (a, b) =>
                byCodePoint(a.stance, b.stance) ||
                byCodePoint(a.fact, b.fact) ||
                byCodePoint((a.privateTo ?? []).join("\0"), (b.privateTo ?? []).join("\0")),
        );

    const sortedUnaware = [...new Set(unaware.map(flattened).filter(Boolean))].sort(byCodePoint);

    const clauses = [
        ...(sortedPresent.length > 0 ? [`present: ${sortedPresent.join(", ")}`] : []),
        ...sortedSections.map(({ heading, body, disputed }) => `${heading}${disputed ? " (disputed)" : ""}: ${body}`),
        ...(sortedRelationships.length > 0
            ? [
                  `relationships: ${sortedRelationships.map((relationship) => `- ${relationshipClause(relationship)}`).join("\n")}`,
              ]
            : []),
        ...entryClauses,
        ...sortedKnowledge.map(knowledgeClause),
        ...(sortedUnaware.length > 0 ? [`does not know: ${sortedUnaware.map((fact) => `"${fact}"`).join("; ")}`] : []),
    ];
    const body = flattened([flattened(title), ...clauses].join(" | "));
    return `${options?.tag ?? itemTag({ lane: "pages", id })} ${body}`;
}

type CardLines = {
    byLane: Map<MemoryManifestLane, string[]>;
    byTier: Record<MemoryTier, Map<MemoryManifestLane, string[]>>;
};

export type FrameHeading = { lane: MemoryManifestLane; tiers: readonly MemoryTier[] };

function pushLine(map: Map<MemoryManifestLane, string[]>, lane: MemoryManifestLane, line: string): void {
    const listed = map.get(lane);
    if (listed) {
        listed.push(line);
    } else {
        map.set(lane, [line]);
    }
}

/**
 * Render each populated lane under its heading, keeping the current-point anchor at the end of `volatile`
 * so `stable` never mutates with per-turn counters or dates.
 */
function renderParts(
    lines: CardLines,
    { timeline = false, storyDate, currentTurn, useDynamicSlot }: CardFrame = {},
): CardParts & { hasPrefixItems: boolean; hasLongTermItems?: boolean; hasMidTermItems?: boolean } {
    const anchor = anchorLine(storyDate, currentTurn);
    if (!useDynamicSlot) {
        const blocks = (part: "stable" | "volatile") =>
            MEMORY_MANIFEST_LANES.filter((lane) => CARD_LANES[lane].part === part && lines.byLane.has(lane)).map(
                (lane) =>
                    [
                        lane === "flow" && timeline ? TIMELINE_HEADING : CARD_LANES[lane].heading,
                        ...lines.byLane.get(lane)!,
                    ].join("\n"),
            );
        const volatile = blocks("volatile");
        if (anchor) volatile.push(anchor);
        return {
            stable: [RULE_HEADER, ...blocks("stable")].join("\n\n"),
            volatile: volatile.join("\n\n"),
            hasPrefixItems: false,
        };
    }

    const longTermHasFlow = lines.byTier.longTerm.has("flow");
    const stableHasFlow = longTermHasFlow || lines.byTier.midTerm.has("flow");
    const tierBlocks = (tier: MemoryTier) => {
        const map = lines.byTier[tier];
        return MEMORY_MANIFEST_LANES.filter((lane) => map.has(lane)).map((lane) => {
            const useTimelineHeading =
                lane === "flow" &&
                timeline &&
                (tier === "longTerm" ||
                    (tier === "midTerm" && !longTermHasFlow) ||
                    (tier === "dynamic" && !stableHasFlow));
            const heading = useTimelineHeading
                ? TIMELINE_HEADING
                : (TIER_LANE_HEADINGS[tier][lane] ?? CARD_LANES[lane].heading);
            return [heading, ...map.get(lane)!].join("\n");
        });
    };
    const longTermBlocks = tierBlocks("longTerm");
    const midTermBlocks = tierBlocks("midTerm");
    const volatileBlocks = tierBlocks("dynamic");
    if (anchor) volatileBlocks.push(anchor);
    const hasLongTerm = longTermBlocks.length > 0;
    const hasMidTerm = midTermBlocks.length > 0;
    const stable = hasLongTerm ? [RULE_HEADER, ...longTermBlocks].join("\n\n") : "";
    const midTerm = hasMidTerm ? (hasLongTerm ? midTermBlocks : [RULE_HEADER, ...midTermBlocks]).join("\n\n") : "";
    const volatile =
        !hasLongTerm && !hasMidTerm
            ? volatileBlocks.length > 0
                ? [RULE_HEADER, ...volatileBlocks].join("\n\n")
                : ""
            : volatileBlocks.join("\n\n");
    return {
        stable,
        ...(midTerm !== "" ? { midTerm } : {}),
        volatile,
        hasPrefixItems: hasLongTerm,
        hasLongTermItems: hasLongTerm,
        hasMidTermItems: hasMidTerm,
    };
}

type RenderableCardItem = Pick<LaneItem, "id" | "lane" | "line" | "order" | "tier"> & {
    fragments?: readonly Pick<LaneFragment, "tier" | "line">[];
};

/** Within a lane the card lists items by `order`, with deterministic codepoint tie-breakers. */
function linesOf(items: readonly RenderableCardItem[]): CardLines {
    const byLane = new Map<MemoryManifestLane, string[]>();
    const byTier: Record<MemoryTier, Map<MemoryManifestLane, string[]>> = {
        longTerm: new Map(),
        midTerm: new Map(),
        dynamic: new Map(),
    };
    for (const { lane, line, tier, fragments } of items.toSorted(
        (a, b) => a.order - b.order || byCodePoint(a.id, b.id) || byCodePoint(a.line, b.line),
    )) {
        pushLine(byLane, lane, line);
        if (fragments && fragments.length > 0) {
            for (const fragment of fragments) {
                pushLine(byTier[fragment.tier], lane, fragment.line);
            }
        } else {
            pushLine(byTier[tier ?? "dynamic"], lane, line);
        }
    }
    return { byLane, byTier };
}

const LEADING_ITEM_TAG = /^\[m:[^\s\]]+\] ?/gm;

/** Remove internal line-leading item/fragment tracking tags so token counts match the sent prompt. */
export function stripCardItemTags(content: string): string {
    return content.includes("[m:") ? content.replace(LEADING_ITEM_TAG, "") : content;
}

/** SHA-256 hex digest of an exact rendered memory card line. */
export function lineHash(line: string): string {
    return createHash("sha256").update(line, "utf8").digest("hex");
}

/** Count a rendered card system message without internal tracking tags. */
export const cardTextTokens = (tokenizer: MemoryTokenizer, content: string) =>
    tokenizer.tokenizeChat({ role: "system", content: stripCardItemTags(content) });

/** Measure per-message framing overhead so per-line and per-fragment counts do not multiply it. */
export async function cardMessageOverhead(tokenizer: MemoryTokenizer): Promise<number> {
    return Math.max(0, await tokenizer.tokenizeChat({ role: "system", content: "" }));
}

/** Count one card line or fragment without internal tracking tags or repeated per-message framing. */
export async function cardLineTokens(
    tokenizer: MemoryTokenizer,
    content: string,
    messageOverhead: number | Promise<number> | (() => Promise<number>),
): Promise<number> {
    const stripped = stripCardItemTags(content);
    if (stripped === "") return 0;
    // Submit the line count before starting or awaiting `messageOverhead` so every candidate is queued concurrently.
    const totalPromise = tokenizer.tokenizeChat({ role: "system", content: stripped });
    const overheadPromise = typeof messageOverhead === "function" ? messageOverhead() : messageOverhead;
    const [total, overhead] = await Promise.all([totalPromise, overheadPromise]);
    return total > overhead ? total - overhead : total;
}

/** Count rendered stable, optional midTerm, and volatile parts as one system message each, without internal tracking tags. */
export async function cardPartsTokens(
    tokenizer: MemoryTokenizer,
    { stable, midTerm, volatile }: CardParts,
): Promise<number> {
    return (
        (stable === "" ? 0 : await cardTextTokens(tokenizer, stable)) +
        (midTerm ? await cardTextTokens(tokenizer, midTerm) : 0) +
        (volatile === "" ? 0 : await cardTextTokens(tokenizer, volatile))
    );
}

/** Render `items` into stable, optional midTerm, and volatile card parts using their lane, tier, and order. */
export function renderCardParts(
    items: readonly RenderableCardItem[],
    frame: CardFrame = {},
): CardParts & { hasPrefixItems: boolean; hasLongTermItems?: boolean; hasMidTermItems?: boolean } {
    return renderParts(linesOf(items), frame);
}

/**
 * Purely removes evidence items and exclusions whose IDs returned to raw history during a late
 * retrim, updating only the volatile card part while leaving emitted stable and midTerm text intact.
 */
export function pruneCardEvidence<T extends MemoryCard>(
    card: T,
    dropIds: ReadonlySet<string>,
    { useDynamicSlot = true }: { useDynamicSlot?: boolean } = {},
): T {
    if (dropIds.size === 0) return card;
    const hasDroppedItem = card.items.some((item) => item.lane === "evidence" && dropIds.has(item.id));
    const hasDroppedExcluded = card.excluded.some((entry) => entry.lane === "evidence" && dropIds.has(entry.id));
    if (!hasDroppedItem && !hasDroppedExcluded) return card;

    let removedTokens = 0;
    const droppedTags = new Set<string>();
    const keptItems: MemoryManifestItem[] = [];
    const keptFragments: (readonly MemoryItemFragment[] | undefined)[] | undefined = card.itemFragments
        ? []
        : undefined;
    for (let index = 0; index < card.items.length; index++) {
        const item = card.items[index];
        if (item.lane === "evidence" && dropIds.has(item.id)) {
            removedTokens += item.tokens;
            droppedTags.add(itemTag({ lane: "evidence", id: item.id }));
            droppedTags.add(`[m:evidence:${encodeURIComponent(item.id)}]`);
        } else {
            keptItems.push(item);
            keptFragments?.push(card.itemFragments![index]);
        }
    }
    const keptExcluded = hasDroppedExcluded
        ? card.excluded.filter((entry) => !(entry.lane === "evidence" && dropIds.has(entry.id)))
        : card.excluded;
    const nextSpend = hasDroppedItem
        ? card.spend.map((entry) =>
              entry.lane === "evidence" ? { ...entry, spent: Math.max(0, entry.spent - removedTokens) } : entry,
          )
        : card.spend;

    let nextVolatile = card.volatile;
    if (hasDroppedItem && card.volatile !== "") {
        const evidenceHeading = CARD_LANES.evidence.heading;
        const blocks = card.volatile.split("\n\n").flatMap((block) => {
            if (block !== evidenceHeading && !block.startsWith(`${evidenceHeading}\n`)) {
                return [block];
            }
            const [heading, ...lines] = block.split("\n");
            const remainingLines = lines.filter((line) => {
                const space = line.indexOf(" ");
                const tag = space === -1 ? line : line.slice(0, space);
                return !droppedTags.has(tag);
            });
            return remainingLines.length > 0 ? [[heading, ...remainingLines].join("\n")] : [];
        });
        const hasStableOrMidTerm = useDynamicSlot ? card.stable !== "" || Boolean(card.midTerm) : keptItems.length > 0;
        if (!hasStableOrMidTerm && (keptItems.length === 0 || blocks.every((block) => block === RULE_HEADER))) {
            nextVolatile = "";
        } else {
            nextVolatile = blocks.join("\n\n");
        }
    }

    const nextStable = !useDynamicSlot && keptItems.length === 0 ? "" : card.stable;
    const hasItemFragments = keptFragments?.some((entry) => entry !== undefined) ?? false;
    const next: MemoryCard = {
        ...card,
        stable: nextStable,
        volatile: nextVolatile,
        items: keptItems,
        excluded: keptExcluded,
        spend: nextSpend,
        ...(card.admitted
            ? { admitted: card.admitted.filter(({ lane, id }) => lane !== "evidence" || !dropIds.has(id)) }
            : {}),
    };
    if (hasItemFragments) {
        next.itemFragments = keptFragments;
    } else {
        delete next.itemFragments;
    }
    return next as T;
}

/** The real frame, including the header, required lines and each nonempty part's own system message. */
export async function cardFrameTokens(
    tokenizer: MemoryTokenizer,
    reserved: readonly RenderableCardItem[],
    headings: readonly FrameHeading[],
    frame: CardFrame,
): Promise<number> {
    const lines = linesOf(reserved);
    for (const { lane, tiers } of headings) {
        if (!lines.byLane.has(lane)) lines.byLane.set(lane, []);
        for (const tier of tiers) {
            if (!lines.byTier[tier].has(lane)) lines.byTier[tier].set(lane, []);
        }
    }
    return cardPartsTokens(tokenizer, renderParts(lines, frame));
}

/** Collect the lane/tier headings needed by active optional lanes. */
export function collectFrameHeadings(lanes: readonly Lane[]): FrameHeading[] {
    return lanes
        .filter(({ target, items, flow }) => target > 0 && (items.length > 0 || (flow?.full.length ?? 0) > 0))
        .map(({ lane, items, flow }) => {
            const tiers = new Set<MemoryTier>();
            const addTiers = (item: LaneItem) => {
                if (item.fragments && item.fragments.length > 0) {
                    for (const fragment of item.fragments) tiers.add(fragment.tier);
                } else {
                    tiers.add(item.tier ?? "dynamic");
                }
            };
            for (const item of items) addTiers(item);
            for (const item of flow?.full ?? []) addTiers(item);
            return { lane, tiers: [...tiers] };
        });
}

/** Tokenize every candidate line, fragment, and optional plain form in parallel, preserving rank order. */
export async function countCardLanes(
    tokenizer: MemoryTokenizer,
    lanes: readonly Lane<LaneCandidate>[],
): Promise<Lane[]> {
    let overhead: Promise<number> | undefined;
    const getOverhead = () => (overhead ??= cardMessageOverhead(tokenizer));
    const count = (content: string) => cardLineTokens(tokenizer, content, getOverhead);
    const countItems = (items: readonly LaneCandidate[]) =>
        Promise.all(
            items.map(async ({ plain, fragments, ...item }) => {
                if (fragments && fragments.length > 0) {
                    const [countedFragments, plainTokens] = await Promise.all([
                        Promise.all(
                            fragments.map(async (fragment) => ({
                                ...fragment,
                                tokens: await count(fragment.line),
                            })),
                        ),
                        plain ? count(plain.line) : 0,
                    ]);
                    const tokens = countedFragments.reduce((sum, fragment) => sum + fragment.tokens, 0);
                    return {
                        ...item,
                        tokens,
                        fragments: countedFragments,
                        ...(plain ? { plain: { line: plain.line, tokens: plainTokens } } : {}),
                    };
                }
                const [tokens, plainTokens] = await Promise.all([count(item.line), plain ? count(plain.line) : 0]);
                return {
                    ...item,
                    tokens,
                    ...(plain ? { plain: { line: plain.line, tokens: plainTokens } } : {}),
                };
            }),
        );
    // `Promise.all` answers in input order, however the counts finish, so lanes and items keep their rank.
    return Promise.all(
        lanes.map(async (lane) => {
            const [items, full] = await Promise.all([countItems(lane.items), countItems(lane.flow?.full ?? [])]);
            return { ...lane, items, flow: lane.flow ? { ...lane.flow, full } : undefined };
        }),
    );
}

/** Validate the required lane against both its target cap and the total memory budget. */
export async function checkRequiredLane(
    tokenizer: MemoryTokenizer,
    counted: readonly Lane[],
    maximum: number,
    frame: CardFrame,
): Promise<{ required: Lane | undefined; reserved: LaneItem[]; reservedTokens: number } | RequiredOverLimit> {
    const required = counted.find(({ lane }) => lane === "required");
    const reserved = required?.items ?? [];
    const reservedTokens = reserved.reduce((sum, { tokens }) => sum + tokens, 0);
    const overLimit = (tokens: number, limit: number): RequiredOverLimit => ({
        type: "requiredOverLimit",
        pages: reserved.map(({ id, tokens: pageTokens }) => ({ id, tokens: pageTokens })),
        tokens,
        limit,
    });
    if (required && reservedTokens > required.target) {
        return overLimit(reservedTokens, required.target);
    }
    if (reserved.length > 0) {
        const alone = await cardPartsTokens(tokenizer, renderCardParts(reserved, frame));
        if (alone > maximum) {
            return overLimit(alone, maximum);
        }
    }
    return { required, reserved, reservedTokens };
}

/**
 * Checks both required-page refusal rules through the card builder before retrieval embeds anything.
 * Even the cheapest enabled optional lane needs its heading and the required frame, which includes
 * the anchor line when there is a `storyDate`. If that frame exhausts the budget, no optional item can
 * enter. This is sufficient, not an exact item-fit test.
 */
export async function preflightMemoryCard(
    tokenizer: MemoryTokenizer,
    { maximum, lanes, storyDate, currentTurn, useDynamicSlot }: CardInput,
): Promise<RequiredOverLimit | { type: "ready"; embeddings: boolean }> {
    const required = lanes.filter(({ lane }) => lane === "required");
    const card = await buildMemoryCard(tokenizer, {
        maximum,
        lanes: required,
        storyDate,
        currentTurn,
        useDynamicSlot,
    });
    if (card.type === "requiredOverLimit") return card;
    const frames = await Promise.all(
        lanes
            .filter(
                ({ lane, target, flow }) =>
                    lane !== "required" && (lane === "flow" && flow ? flow.timeline || flow.titles > 0 : target > 0),
            )
            .map(({ lane, flow }) =>
                cardFrameTokens(tokenizer, required[0]?.items ?? [], [{ lane, tiers: ["dynamic"] }], {
                    timeline: flow?.timeline,
                    storyDate,
                    currentTurn,
                    useDynamicSlot,
                }),
            ),
    );
    return { type: "ready", embeddings: maximum > Math.min(...frames) };
}

/**
 * The card of `lanes` under `maximum`, or the required lane's refusal. That lane is reserved first: over
 * its target, or rendered alone over `maximum`, it refuses, because nothing may cut it. Rendered alone
 * includes the header, so with a `storyDate` the refusal counts the anchor line.
 *
 * Every other line and its optional plain form is counted, the frame (the rule header, the anchor line
 * of a `storyDate`, the required lines, the headings of the other lanes with items, and each part's own
 * message) comes off `maximum`, and `spendLanes` shares the rest.
 * Lines counted apart need not add up to the text they make, so the rendered parts are counted too, each
 * as one system chat, and while their sum is over `maximum` the last admitted item goes as `budget`.
 * Required items are admitted first and fit alone, so none of them goes. Then come the flow core run
 * newest first, its titles, other lanes' core items, lending, and the flow extension with the titles
 * it moved. Flow tries refused key-line forms plain; after lending, fitting key lines return in place
 * before extension. Evidence goes before the full line it requires, and extension admissions before core
 * ones. This trim only removes items. With no item left, both parts are empty and the card costs
 * nothing, with a story date too.
 *
 * Every lane's lines and plain forms are submitted together. The tokenizer's own queues (the
 * per-send memo in assemble.ts, the Google count queue in tokens.ts, and the worker lanes) bound them.
 */
export async function buildMemoryCard(
    tokenizer: MemoryTokenizer,
    { maximum, lanes, storyDate, currentTurn, useDynamicSlot }: CardInput,
): Promise<MemoryCard | RequiredOverLimit> {
    const frame: CardFrame = {
        timeline: lanes.some(({ lane, flow }) => lane === "flow" && flow?.timeline),
        storyDate,
        currentTurn,
        useDynamicSlot,
    };
    const counted = await countCardLanes(tokenizer, lanes);
    const checked = await checkRequiredLane(tokenizer, counted, maximum, frame);
    if ("type" in checked) {
        return checked;
    }
    const { required, reserved, reservedTokens } = checked;

    const spending = counted.filter((lane) => lane !== required);
    const headings = collectFrameHeadings(spending);
    const frameCost = await cardFrameTokens(tokenizer, reserved, headings, frame);
    const {
        included: admitted,
        excluded,
        spend,
    } = spendLanes({
        maximum: maximum - frameCost,
        lanes: spending,
    });
    const included = [...reserved, ...admitted];
    if (required) {
        spend.unshift({ lane: "required", target: required.target, spent: reservedTokens });
    }
    while (included.length > 0) {
        const parts = renderCardParts(included, frame);
        const whole = await cardPartsTokens(tokenizer, parts);
        if (whole <= maximum) {
            const items = included.map(({ id, kind, lane, reason, tokens, slots }) => {
                return { id, kind, lane, reason, tokens, verified: false, ...(slots ? { slots } : {}) };
            });
            const itemFragments = useDynamicSlot
                ? included.map((item) =>
                      item.fragments && item.fragments.length > 0
                          ? item.fragments.map(({ tag, slots }) => ({ tag, slots }))
                          : undefined,
                  )
                : undefined;
            const hasItemFragments = itemFragments?.some((entry) => entry !== undefined) ?? false;
            return {
                type: "card",
                ...parts,
                tokens: whole,
                items,
                ...(hasItemFragments ? { itemFragments } : {}),
                excluded,
                spend,
                ...(useDynamicSlot ? { admitted: included } : {}),
            };
        }
        const { id, kind, lane, tokens } = included.pop()!;
        excluded.push({ id, kind, lane, reason: "budget" });
        spend.find((row) => row.lane === lane)!.spent -= tokens;
    }
    return { type: "card", stable: "", volatile: "", tokens: 0, hasPrefixItems: false, items: [], excluded, spend };
}
