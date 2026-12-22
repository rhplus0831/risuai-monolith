import {
    CHARACTER_SECTION_SLOTS,
    type CharacterSectionSlot,
    type MemoryManifestItem,
    type MemoryManifestLane,
    type MemorySlotOmissionReason,
} from "../../../../../shared/structuredMemory.ts";
import type { MemoryTokenizer } from "../host.ts";
import {
    buildMemoryCard,
    cardFrameTokens,
    cardLineTokens,
    cardMessageOverhead,
    cardPartsTokens,
    checkRequiredLane,
    collectFrameHeadings,
    countCardLanes,
    itemTag,
    renderCardParts,
    type CardFrame,
    type CardInput,
    type MemoryCard,
    type MemoryItemFragment,
    type RequiredOverLimit,
} from "./card.ts";
import {
    itemKey,
    spendLanes,
    type ExcludedItem,
    type Lane,
    type LaneFragment,
    type LaneItem,
    type LaneSpend,
    type MemoryTier,
    type RetainedCharacterLongTerm,
} from "./lanes.ts";
import {
    estimateCacheExpiry,
    lineHash,
    placementItemKey,
    resolvePlacementPolicy,
    type CacheExpiryEstimate,
    type CommittedPrefixItem,
    type PlacementPolicy,
    type PlacementRebuildReason,
    type PlacementRebuildScope,
    type PlacementSnapshot,
} from "./placementState.ts";

/**
 * Separates memory output placement from retrieval selection:
 *
 * - Output order stabilization: non-chronological lanes (`pages`, `threads`, `evidence`) keep the
 *   previous relative order for retained items and append newly admitted items at the end in
 *   deterministic selection rank order. Chronological lanes (`flow`, `events`) keep chronological
 *   order, and `required` keeps scene / stored `always` order.
 * - Committed prefix reuse: when `useDynamicSlot` and placement are enabled, verified
 *   `longTerm` prefix items stay pinned verbatim in `stable` across turns while `midTerm` items render
 *   directly into the dynamic slot (`Ongoing details:`) and newly settled optional `longTerm` candidates
 *   are temporarily staged into `volatile` until a batch flush threshold, count high-water mark,
 *   invalidation, or dynamic headroom pressure triggers compaction.
 * - Batch compaction: rebuilds the prefix to a low-water token target (`lowWaterRatio`) and flow
 *   count low-water mark (`flowLowWaterCount`) so subsequent turns have headroom without 1-by-1 churn.
 */

export type MemoryCoalesceReason = "lore_changed" | "preceding_prefix_changed" | "intervening_prefix_changed";

export type PlacementOptions = {
    previous?: PlacementSnapshot;
    policy?: Partial<PlacementPolicy>;
    /** Wall-clock timestamp (ms) used for `committedAt` and pre-send cache TTL expiry estimation. */
    now?: number;
    /** Bypass fast prefix reuse and run the batch rebuild/compaction path in this turn. */
    forceRebuild?: boolean;
    /**
     * Consolidate valid, budget-fitting pending `longTerm` items because an earlier cache boundary
     * changed, without triggering aggressive timeline eviction or raw-buffer batch trims.
     */
    coalescePendingLongTerm?: MemoryCoalesceReason;
    /** Live-verified retained `pages#longTerm` character fragments and optional volatile deltas. */
    retainedCharacterLongTerm?: ReadonlyMap<string, RetainedCharacterLongTerm>;
};

export type PlacementRebuildDetail = {
    tierPromoted: boolean;
    timelineCompacted: boolean;
};

export type PlacedMemoryCard = MemoryCard & {
    placement?: PlacementSnapshot;
    /** Metadata describing what work ran when the prefix rebuilt on a turn with a previous snapshot. */
    placementRebuildDetail?: PlacementRebuildDetail;
    /** Whether `previous` carried at least one committed `longTerm` prefix item before this turn. */
    hadPreviousLongTerm?: boolean;
    /** Item or fragment tags of newly settled `longTerm` candidates staged into `volatile` on fast reuse. */
    stagedLongTermTags?: readonly string[];
    /** True when the rebuild ran only to coalesce onto a preceding cache break (skip raw-buffer batch trim). */
    precedingCacheCoalesced?: boolean;
};

const STABILIZED_LANES: readonly MemoryManifestLane[] = ["pages", "threads", "evidence"];
const byCodePoint = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function isPrefixTier(tier?: MemoryTier): tier is "longTerm" {
    return tier === "longTerm";
}

function hasPrefixContent(item: Pick<LaneItem, "tier" | "fragments">): boolean {
    if (item.fragments && item.fragments.length > 0) {
        return item.fragments.some((fragment) => isPrefixTier(fragment.tier));
    }
    return isPrefixTier(item.tier);
}

function itemPlacementKey(item: Pick<LaneItem, "lane" | "id" | "reason" | "fragments">): string {
    if (item.fragments && item.fragments.length === 1) {
        return placementItemKey(item.lane, item.id, item.reason, item.fragments[0].key);
    }
    return placementItemKey(item.lane, item.id, item.reason);
}

function fragmentSlotKey(lane: MemoryManifestLane, id: string, fragment: string): string {
    return `${lane}:${id}#${fragment}`;
}

function filterSlotsForFragments(
    slots: MemoryManifestItem["slots"],
    fragments: readonly LaneFragment[],
): MemoryManifestItem["slots"] {
    if (!slots) return undefined;
    const admittedSlots = new Set(fragments.flatMap((fragment) => fragment.slots));
    const included = CHARACTER_SECTION_SLOTS.filter((slot) => admittedSlots.has(slot));
    if (!slots.omitted) {
        return { included };
    }
    const omitted: Partial<Record<CharacterSectionSlot, MemorySlotOmissionReason>> = {};
    for (const [slot, reason] of Object.entries(slots.omitted) as [CharacterSectionSlot, MemorySlotOmissionReason][]) {
        if (!admittedSlots.has(slot)) {
            omitted[slot] = reason;
        }
    }
    return Object.keys(omitted).length > 0 ? { included, omitted } : { included };
}

/**
 * Build manifest `items` and runtime-only `itemFragments` from admitted `LaneItem`s, re-merging
 * pinned prefix fragments and dynamic residual fragments of the same `(lane, id)` into one item.
 */
function toManifestWithFragments(
    included: readonly LaneItem[],
    splitMode: boolean,
): {
    items: MemoryManifestItem[];
    itemFragments?: readonly (readonly MemoryItemFragment[] | undefined)[];
} {
    const merged: {
        item: MemoryManifestItem;
        rawSlots?: MemoryManifestItem["slots"];
        fragments: LaneFragment[];
    }[] = [];
    const indexByKey = new Map<string, number>();

    for (const entry of included) {
        const key = itemKey(entry);
        const existingIndex = indexByKey.get(key);
        if (existingIndex !== undefined && entry.fragments && entry.fragments.length > 0) {
            const target = merged[existingIndex];
            target.item.tokens += entry.tokens;
            target.item.reason = entry.reason;
            if (entry.slots) target.rawSlots = entry.slots;
            target.fragments.push(...entry.fragments);
            continue;
        }
        const fragments = entry.fragments ? [...entry.fragments] : [];
        const manifestItem: MemoryManifestItem = {
            id: entry.id,
            kind: entry.kind,
            lane: entry.lane,
            reason: entry.reason,
            tokens: entry.tokens,
            verified: false,
            ...(entry.slots ? { slots: entry.slots } : {}),
        };
        indexByKey.set(key, merged.length);
        merged.push({ item: manifestItem, rawSlots: entry.slots, fragments });
    }

    const items = merged.map(({ item, rawSlots, fragments }) => {
        if (splitMode && fragments.length > 0 && rawSlots) {
            return { ...item, slots: filterSlotsForFragments(rawSlots, fragments) };
        }
        return item;
    });

    if (!splitMode) {
        return { items };
    }
    const itemFragments = merged.map(({ fragments }) =>
        fragments.length > 0 ? fragments.map(({ tag, slots }) => ({ tag, slots })) : undefined,
    );
    const hasFragments = itemFragments.some((entry) => entry !== undefined);
    return hasFragments ? { items, itemFragments } : { items };
}

/**
 * Stabilize output `order` for non-chronological lanes (`pages`, `threads`, `evidence`) without
 * altering admission order. Retained items keep their previous relative order (`0..k-1`), and newly
 * admitted items are appended (`k..n-1`) in deterministic rank order. Pinned prefix keys are left
 * untouched so `stable` bytes never shift.
 */
export function stabilizeLaneOrders(
    items: readonly LaneItem[],
    previousLaneOrders?: Readonly<Partial<Record<MemoryManifestLane, readonly string[]>>>,
    pinnedKeys?: ReadonlySet<string>,
): LaneItem[] {
    if (!previousLaneOrders) return [...items];

    const updatedOrders = new Map<number, number>();
    for (const lane of STABILIZED_LANES) {
        const prevOrder = previousLaneOrders[lane];
        if (!prevOrder || prevOrder.length === 0) continue;

        const prevIndex = new Map<string, number>();
        prevOrder.forEach((key, index) => {
            if (!prevIndex.has(key)) prevIndex.set(key, index);
        });

        let maxPinnedOrder = -1;
        const laneEntries: { index: number; item: LaneItem }[] = [];
        items.forEach((item, index) => {
            if (item.lane !== lane) return;
            if (pinnedKeys?.has(itemPlacementKey(item))) {
                if (item.order > maxPinnedOrder) maxPinnedOrder = item.order;
                return;
            }
            laneEntries.push({ index, item });
        });
        if (laneEntries.length === 0) continue;

        const retained: { index: number; item: LaneItem; prevPos: number }[] = [];
        const newlyAdmitted: { index: number; item: LaneItem }[] = [];
        for (const entry of laneEntries) {
            const pos = prevIndex.get(itemKey(entry.item));
            if (pos !== undefined) {
                retained.push({ ...entry, prevPos: pos });
            } else {
                newlyAdmitted.push(entry);
            }
        }
        retained.sort((a, b) => a.prevPos - b.prevPos || byCodePoint(a.item.id, b.item.id));
        newlyAdmitted.sort(
            (a, b) =>
                a.item.order - b.item.order ||
                byCodePoint(a.item.id, b.item.id) ||
                byCodePoint(a.item.line, b.item.line),
        );

        let nextOrder = maxPinnedOrder + 1;
        for (const entry of retained) {
            updatedOrders.set(entry.index, nextOrder++);
        }
        for (const entry of newlyAdmitted) {
            updatedOrders.set(entry.index, nextOrder++);
        }
    }

    if (updatedOrders.size === 0) return [...items];
    return items.map((item, index) => {
        const order = updatedOrders.get(index);
        return order === undefined ? item : { ...item, order };
    });
}

function extractLaneOrders(items: readonly LaneItem[]): Partial<Record<MemoryManifestLane, string[]>> {
    const laneOrders: Partial<Record<MemoryManifestLane, string[]>> = {};
    for (const lane of STABILIZED_LANES) {
        const ordered = items
            .filter((item) => item.lane === lane)
            .toSorted((a, b) => a.order - b.order || byCodePoint(a.id, b.id) || byCodePoint(a.line, b.line));
        if (ordered.length === 0) continue;
        const keys: string[] = [];
        const seen = new Set<string>();
        for (const item of ordered) {
            const key = itemKey(item);
            if (!seen.has(key)) {
                seen.add(key);
                keys.push(key);
            }
        }
        laneOrders[lane] = keys;
    }
    return laneOrders;
}

interface PrefixFlowBoundary {
    maxOrder?: number;
    maxId?: string;
    seenCount: number;
    seenIds: readonly string[];
    orderById: Map<string, number>;
}

/**
 * Rendered `placementItemKey` sequence for `longTerm` items and fragments in the `required` lane,
 * ordered identically to `renderCardParts` so non-`longTerm` `required` items (`scene` or
 * `midTerm`/`dynamic`-only `always` pages) entering or leaving `required` never shift `longTerm` rank.
 */
function requiredLongTermKeys(items: readonly LaneItem[]): string[] {
    const keys: string[] = [];
    for (const item of items
        .filter((entry) => entry.lane === "required")
        .toSorted((a, b) => a.order - b.order || byCodePoint(a.id, b.id) || byCodePoint(a.line, b.line))) {
        if (item.fragments && item.fragments.length > 0) {
            for (const fragment of item.fragments) {
                if (isPrefixTier(fragment.tier)) {
                    keys.push(placementItemKey(item.lane, item.id, item.reason, fragment.key));
                }
            }
            continue;
        }
        if (isPrefixTier(item.tier)) {
            keys.push(placementItemKey(item.lane, item.id, item.reason));
        }
    }
    return keys;
}

function extractPrefixItems(included: readonly LaneItem[]): CommittedPrefixItem[] {
    const requiredOrderByKey = new Map<string, number>();
    requiredLongTermKeys(included).forEach((key, index) => {
        if (!requiredOrderByKey.has(key)) {
            requiredOrderByKey.set(key, index);
        }
    });
    const prefixItems: CommittedPrefixItem[] = [];
    for (const item of included) {
        if (item.fragments && item.fragments.length > 0) {
            for (const fragment of item.fragments) {
                if (!isPrefixTier(fragment.tier) || fragment.key === "longTermStaged") continue;
                const key = placementItemKey(item.lane, item.id, item.reason, fragment.key);
                prefixItems.push({
                    key,
                    id: item.id,
                    lane: item.lane,
                    tier: fragment.tier,
                    reason: item.reason,
                    fragment: fragment.key,
                    ...(fragment.longTermMeta ? { characterLongTerm: fragment.longTermMeta } : {}),
                    rawHash: lineHash(fragment.line),
                    tokens: fragment.tokens,
                    order: item.lane === "required" ? (requiredOrderByKey.get(key) ?? item.order) : item.order,
                });
            }
            continue;
        }
        if (!isPrefixTier(item.tier)) continue;
        const key = placementItemKey(item.lane, item.id, item.reason);
        prefixItems.push({
            key,
            id: item.id,
            lane: item.lane,
            tier: item.tier,
            reason: item.reason,
            rawHash: lineHash(item.line),
            tokens: item.tokens,
            order: item.lane === "required" ? (requiredOrderByKey.get(key) ?? item.order) : item.order,
        });
    }
    return prefixItems;
}

function buildPlacementSnapshot(
    included: readonly LaneItem[],
    rebuilt: boolean,
    compactionCount: number,
    now: number,
    previous?: PlacementSnapshot,
    flowBoundary?: PrefixFlowBoundary,
    cacheExpiryEstimate?: CacheExpiryEstimate,
    options?: {
        longTermRebuilt?: boolean;
        rebuildScope?: PlacementRebuildScope;
        rebuildReason?: PlacementRebuildReason;
        reusedPrefixFlowIds?: readonly string[];
    },
): PlacementSnapshot {
    const laneOrders = extractLaneOrders(included);
    const longTermRebuilt = options?.longTermRebuilt ?? rebuilt;
    const rebuildScope: PlacementRebuildScope = options?.rebuildScope ?? (longTermRebuilt ? "longTerm" : "none");
    const rebuildReason: PlacementRebuildReason = options?.rebuildReason ?? (rebuilt ? "longTerm_changed" : "none");
    const seenPrefixFlowIds = options?.reusedPrefixFlowIds ?? previous?.seenPrefixFlowIds;
    const seenPrefixFlowCount = options?.reusedPrefixFlowIds?.length ?? previous?.seenPrefixFlowCount;

    if (!longTermRebuilt && previous) {
        const keptLongTerm = previous.prefixItems.filter((item) => item.tier === "longTerm");
        const prefixTokens = keptLongTerm.reduce((sum, item) => sum + item.tokens, 0);
        const prefixFlowCount = keptLongTerm.filter(
            (item) => item.lane === "flow" && item.reason === "timeline",
        ).length;
        return {
            prefixItems: keptLongTerm,
            laneOrders,
            prefixTokens,
            prefixFlowCount,
            ...(previous.maxSeenPrefixFlowOrder !== undefined
                ? { maxSeenPrefixFlowOrder: previous.maxSeenPrefixFlowOrder }
                : {}),
            ...(previous.maxSeenPrefixFlowId !== undefined
                ? { maxSeenPrefixFlowId: previous.maxSeenPrefixFlowId }
                : {}),
            ...(seenPrefixFlowCount !== undefined ? { seenPrefixFlowCount } : {}),
            ...(seenPrefixFlowIds !== undefined ? { seenPrefixFlowIds } : {}),
            committedAt: now,
            compactionCount: previous.compactionCount,
            rebuilt: false,
            longTermRebuilt: false,
            midTermRebuilt: false,
            rebuildScope: "none",
            rebuildReason: "none",
            ...(cacheExpiryEstimate ? { cacheExpiryEstimate } : {}),
            ...(previous.coalescedCount !== undefined ? { coalescedCount: previous.coalescedCount } : {}),
        };
    }

    const prefixItems = extractPrefixItems(included);
    const prefixTokens = prefixItems.reduce((sum, item) => sum + item.tokens, 0);
    const prefixFlowCount = prefixItems.filter((item) => item.lane === "flow" && item.reason === "timeline").length;
    return {
        prefixItems,
        laneOrders,
        prefixTokens,
        prefixFlowCount,
        ...(flowBoundary?.maxOrder !== undefined ? { maxSeenPrefixFlowOrder: flowBoundary.maxOrder } : {}),
        ...(flowBoundary?.maxId !== undefined ? { maxSeenPrefixFlowId: flowBoundary.maxId } : {}),
        ...(flowBoundary !== undefined && flowBoundary.maxId !== undefined
            ? { seenPrefixFlowCount: flowBoundary.seenCount, seenPrefixFlowIds: flowBoundary.seenIds }
            : {}),
        committedAt: now,
        compactionCount,
        rebuilt,
        longTermRebuilt,
        midTermRebuilt: false,
        rebuildScope,
        rebuildReason,
        ...(cacheExpiryEstimate ? { cacheExpiryEstimate } : {}),
        ...(previous?.coalescedCount !== undefined ? { coalescedCount: previous.coalescedCount } : {}),
    };
}

function computeRebuildDetail(
    previous: PlacementSnapshot,
    nextPrefixItems: readonly CommittedPrefixItem[],
    flowCompacted: boolean,
): PlacementRebuildDetail {
    const prevByKey = new Map(previous.prefixItems.map((item) => [item.key, item]));
    const prefixChanged =
        nextPrefixItems.length !== previous.prefixItems.length ||
        nextPrefixItems.some((item, idx) => {
            const prev = previous.prefixItems[idx];
            return !prev || prev.key !== item.key || prev.rawHash !== item.rawHash || prev.tier !== item.tier;
        });
    const hasNewlySettled = nextPrefixItems.some((item) => !prevByKey.has(item.key));
    return {
        tierPromoted: hasNewlySettled || prefixChanged,
        timelineCompacted: flowCompacted,
    };
}

function computePrefixFlowBoundary(lanes: readonly Lane[]): PrefixFlowBoundary {
    let maxOrder: number | undefined;
    let maxId: string | undefined;
    const orderById = new Map<string, number>();
    for (const lane of lanes) {
        if (lane.lane !== "flow" || lane.target <= 0) continue;
        const candidates = lane.flow?.timeline ? [...lane.flow.full, ...lane.items] : lane.items;
        for (const candidate of candidates) {
            if (!isPrefixTier(candidate.tier)) continue;
            const existing = orderById.get(candidate.id);
            if (existing === undefined || candidate.order > existing) {
                orderById.set(candidate.id, candidate.order);
            }
            if (
                maxOrder === undefined ||
                candidate.order > maxOrder ||
                (candidate.order === maxOrder && maxId !== undefined && byCodePoint(candidate.id, maxId) > 0)
            ) {
                maxOrder = candidate.order;
                maxId = candidate.id;
            }
        }
    }
    const seenIds = [...orderById.entries()]
        .toSorted(([idA, orderA], [idB, orderB]) => orderA - orderB || byCodePoint(idA, idB))
        .map(([id]) => id);
    return {
        ...(maxOrder !== undefined ? { maxOrder } : {}),
        ...(maxId !== undefined ? { maxId } : {}),
        seenCount: orderById.size,
        seenIds,
        orderById,
    };
}

/** Estimate core target token demand for non-pinned candidates so fast reuse never starves dynamic lanes. */
function computeNeededDynamicCore(
    lanes: readonly Lane[],
    pinnedOptional: readonly LaneItem[],
    pinnedFullFlowIds: ReadonlySet<string>,
): number {
    let needed = 0;
    for (const lane of lanes) {
        if (lane.target <= 0) continue;
        if (lane.lane === "flow" && lane.flow?.timeline) {
            let flowSpent = 0;
            const runIds = new Set<string>();
            for (const candidate of lane.flow.full) {
                const chosen =
                    flowSpent + candidate.tokens <= lane.target
                        ? candidate
                        : candidate.plain && flowSpent + candidate.plain.tokens <= lane.target
                          ? candidate.plain
                          : undefined;
                if (!chosen) break;
                flowSpent += chosen.tokens;
                runIds.add(candidate.id);
            }
            needed += flowSpent;
            let titlesTaken = 0;
            for (const title of lane.items) {
                if (titlesTaken >= lane.flow.titles) break;
                if (runIds.has(title.id)) continue;
                needed += title.tokens;
                titlesTaken++;
            }
            continue;
        }
        const pinnedCount = pinnedOptional.filter((item) => item.lane === lane.lane).length;
        let laneSpent = 0;
        let admitted = pinnedCount;
        for (const item of lane.items) {
            if (lane.lane === "events" && pinnedFullFlowIds.has(item.id)) continue;
            if (lane.limit !== undefined && admitted >= lane.limit) break;
            if (laneSpent + item.tokens <= lane.target) {
                laneSpent += item.tokens;
                admitted++;
            }
        }
        needed += laneSpent;
    }
    return needed;
}

interface TrimOverflowFlowResult {
    trimmedAny: boolean;
    trimmedItems: LaneItem[];
}

/**
 * Trim oldest optional prefix `flow` items when core rounds packed total tokens past `lowWaterMax`.
 * Never trims `required` or `dynamic` items, and never orphans admitted `evidence` via `requires`.
 */
function trimOverflowPrefixFlow(
    admitted: LaneItem[],
    excluded: ExcludedItem[],
    spend: LaneSpend[],
    compactFrameCost: number,
    lowWaterMax: number,
): TrimOverflowFlowResult {
    let estimatedWhole = compactFrameCost + admitted.reduce((sum, item) => sum + item.tokens, 0);
    if (estimatedWhole <= lowWaterMax) return { trimmedAny: false, trimmedItems: [] };

    const admittedEvents = new Set(admitted.filter((item) => item.lane === "events").map((item) => item.id));
    const evidenceDeps = new Set(
        admitted
            .filter((item) => item.lane === "evidence" && item.requires !== undefined)
            .map((item) => item.requires!),
    );

    const trimmable = admitted
        .filter(
            (item) =>
                item.lane === "flow" &&
                isPrefixTier(item.tier) &&
                !(
                    item.reason === "timeline" &&
                    evidenceDeps.has(itemKey({ lane: "events", id: item.id })) &&
                    !admittedEvents.has(item.id)
                ),
        )
        .toSorted(
            (a, b) =>
                // Trim older titles first, then oldest full timeline lines.
                Number(a.reason === "timeline") - Number(b.reason === "timeline") ||
                a.order - b.order ||
                byCodePoint(a.id, b.id),
        );

    const spendRow = spend.find((row) => row.lane === "flow");
    const trimmedItems: LaneItem[] = [];
    for (const candidate of trimmable) {
        if (estimatedWhole <= lowWaterMax) break;
        const index = admitted.indexOf(candidate);
        if (index < 0) continue;
        admitted.splice(index, 1);
        excluded.push({ id: candidate.id, kind: candidate.kind, lane: candidate.lane, reason: "budget" });
        if (spendRow) spendRow.spent -= candidate.tokens;
        estimatedWhole -= candidate.tokens;
        trimmedItems.push(candidate);
    }
    return { trimmedAny: trimmedItems.length > 0, trimmedItems };
}

/**
 * Builds a Structured Memory card with output-order stabilization, committed prefix reuse, and
 * batch compaction. When placement is disabled, delegates directly to `buildMemoryCard`.
 */
export async function buildPlacedMemoryCard(
    tokenizer: MemoryTokenizer,
    cardInput: CardInput,
    placementOptions?: PlacementOptions,
): Promise<PlacedMemoryCard | RequiredOverLimit> {
    const policy = resolvePlacementPolicy(placementOptions?.policy);
    const previous = placementOptions?.previous;
    const now = placementOptions?.now ?? Date.now();
    const forceRebuild = placementOptions?.forceRebuild === true;
    const cacheExpiryEstimate = estimateCacheExpiry(previous, now, policy);

    if (!policy.enabled) {
        return buildMemoryCard(tokenizer, cardInput);
    }

    const { maximum, lanes, storyDate, currentTurn, useDynamicSlot } = cardInput;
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

    // Non-split mode: no prefix pinning, but keep non-chronological lane output order stabilized.
    if (!useDynamicSlot) {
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
        const included = stabilizeLaneOrders([...reserved, ...admitted], previous?.laneOrders);
        if (required) {
            spend.unshift({ lane: "required", target: required.target, spent: reservedTokens });
        }
        while (included.length > 0) {
            const parts = renderCardParts(included, frame);
            const whole = await cardPartsTokens(tokenizer, parts);
            if (whole <= maximum) {
                return {
                    type: "card",
                    ...parts,
                    tokens: whole,
                    ...toManifestWithFragments(included, false),
                    excluded,
                    spend,
                    placement: {
                        prefixItems: [],
                        laneOrders: extractLaneOrders(included),
                        prefixTokens: 0,
                        prefixFlowCount: 0,
                        committedAt: now,
                        compactionCount: previous?.compactionCount ?? 0,
                        rebuilt: false,
                        ...(cacheExpiryEstimate ? { cacheExpiryEstimate } : {}),
                        ...(previous?.coalescedCount !== undefined ? { coalescedCount: previous.coalescedCount } : {}),
                    },
                };
            }
            const { id, kind, lane, tokens } = included.pop()!;
            excluded.push({ id, kind, lane, reason: "budget" });
            spend.find((row) => row.lane === lane)!.spent -= tokens;
        }
        return {
            type: "card",
            stable: "",
            volatile: "",
            tokens: 0,
            hasPrefixItems: false,
            items: [],
            excluded,
            spend,
            placement: {
                prefixItems: [],
                laneOrders: {},
                prefixTokens: 0,
                prefixFlowCount: 0,
                committedAt: now,
                compactionCount: previous?.compactionCount ?? 0,
                rebuilt: false,
                ...(cacheExpiryEstimate ? { cacheExpiryEstimate } : {}),
                ...(previous?.coalescedCount !== undefined ? { coalescedCount: previous.coalescedCount } : {}),
            },
        };
    }

    // Build lookup of current eligible candidates (whole items and tier fragments) for per-item prefix re-verification.
    const candidateByKey = new Map<string, LaneItem>();
    const fragmentCandidateByKey = new Map<string, { item: LaneItem; fragment: LaneFragment }>();
    const pagesFragmentBySlot = new Map<string, { item: LaneItem; fragment: LaneFragment }>();
    const currentPagesItemById = new Map<string, LaneItem>();
    const pagesLaneOpen = spending.some((lane) => lane.lane === "pages" && lane.target > 0);
    const registerCandidate = (item: LaneItem) => {
        if (item.lane === "pages") {
            currentPagesItemById.set(item.id, item);
        }
        if (item.fragments && item.fragments.length > 0) {
            for (const fragment of item.fragments) {
                fragmentCandidateByKey.set(placementItemKey(item.lane, item.id, item.reason, fragment.key), {
                    item,
                    fragment,
                });
                if (item.lane === "pages") {
                    pagesFragmentBySlot.set(fragmentSlotKey(item.lane, item.id, fragment.key), { item, fragment });
                }
            }
            return;
        }
        candidateByKey.set(placementItemKey(item.lane, item.id, item.reason), item);
    };
    for (const item of reserved) {
        registerCandidate(item);
    }
    for (const lane of spending) {
        if (lane.target <= 0) continue;
        for (const item of lane.items) {
            registerCandidate(item);
        }
        if (lane.flow?.timeline) {
            for (const item of lane.flow.full) {
                registerCandidate(item);
            }
        }
    }

    let longTermInvalidated = false;
    const pinnedLongTermOptional: LaneItem[] = [];
    const committedFlowIds = new Set<string>();
    const committedFlowFullOrders: number[] = [];
    const committedFlowTitleOrders: number[] = [];
    const committedFlowOrderPairs: { prevOrder: number; currentOrder: number; id: string }[] = [];
    const matchedLongTermKeys = new Set<string>();
    const pinnedLongTermSlotKeys = new Set<string>();

    const prevLongTermItems = previous ? previous.prefixItems.filter((item) => item.tier === "longTerm") : [];

    type CountedRetainedCharacterLongTerm = {
        id: string;
        reason: string;
        fragment: LaneFragment;
        slots: NonNullable<MemoryManifestItem["slots"]>;
        stagedDelta?: LaneFragment;
    };
    const countedRetained = new Map<string, CountedRetainedCharacterLongTerm>();
    if (
        previous &&
        prevLongTermItems.length > 0 &&
        placementOptions?.retainedCharacterLongTerm &&
        placementOptions.retainedCharacterLongTerm.size > 0
    ) {
        let overhead: Promise<number> | undefined;
        const getOverhead = () => (overhead ??= cardMessageOverhead(tokenizer));
        const count = (content: string) => cardLineTokens(tokenizer, content, getOverhead);
        await Promise.all(
            [...placementOptions.retainedCharacterLongTerm.entries()].map(async ([id, entry]) => {
                const [fragTokens, deltaTokens] = await Promise.all([
                    count(entry.fragment.line),
                    entry.stagedDelta ? count(entry.stagedDelta.line) : Promise.resolve(0),
                ]);
                countedRetained.set(id, {
                    id: entry.id,
                    reason: entry.reason,
                    fragment: { ...entry.fragment, tokens: fragTokens },
                    slots: entry.slots,
                    ...(entry.stagedDelta ? { stagedDelta: { ...entry.stagedDelta, tokens: deltaTokens } } : {}),
                });
            }),
        );
    }

    if (previous && prevLongTermItems.length > 0) {
        const validateLongTermItems = (
            items: readonly CommittedPrefixItem[],
            pinnedOut: LaneItem[],
            matchedKeys: Set<string>,
            pinnedSlotKeys: Set<string>,
        ): boolean => {
            for (const prevItem of items) {
                if (
                    prevItem.lane === "pages" &&
                    prevItem.fragment === "longTerm" &&
                    prevItem.characterLongTerm !== undefined &&
                    placementOptions?.retainedCharacterLongTerm !== undefined
                ) {
                    if (!pagesLaneOpen) {
                        return true;
                    }
                    const retained = countedRetained.get(prevItem.id);
                    if (
                        !retained ||
                        retained.fragment.tier !== "longTerm" ||
                        lineHash(retained.fragment.line) !== prevItem.rawHash
                    ) {
                        return true;
                    }
                    const currentItem = currentPagesItemById.get(prevItem.id);
                    const reason = currentItem?.reason ?? retained.reason;
                    matchedKeys.add(placementItemKey(prevItem.lane, prevItem.id, reason, retained.fragment.key));
                    pinnedSlotKeys.add(fragmentSlotKey(prevItem.lane, prevItem.id, retained.fragment.key));
                    pinnedOut.push({
                        id: prevItem.id,
                        kind: "page",
                        lane: "pages",
                        reason,
                        score: currentItem?.score ?? 0,
                        order: prevItem.order,
                        line: retained.fragment.line,
                        tokens: retained.fragment.tokens,
                        tier: "longTerm",
                        slots: retained.slots,
                        fragments: [retained.fragment],
                    });
                    continue;
                }
                if (prevItem.fragment !== undefined) {
                    const found =
                        fragmentCandidateByKey.get(prevItem.key) ??
                        (prevItem.lane === "pages"
                            ? pagesFragmentBySlot.get(fragmentSlotKey(prevItem.lane, prevItem.id, prevItem.fragment))
                            : undefined);
                    if (!found || found.fragment.tier !== "longTerm") {
                        return true;
                    }
                    if (lineHash(found.fragment.line) !== prevItem.rawHash) {
                        return true;
                    }
                    matchedKeys.add(
                        placementItemKey(found.item.lane, found.item.id, found.item.reason, found.fragment.key),
                    );
                    pinnedSlotKeys.add(fragmentSlotKey(found.item.lane, found.item.id, found.fragment.key));
                    if (prevItem.lane !== "required") {
                        pinnedOut.push({
                            ...found.item,
                            line: found.fragment.line,
                            tokens: found.fragment.tokens,
                            tier: found.fragment.tier,
                            order: prevItem.order,
                            fragments: [found.fragment],
                        });
                    }
                    continue;
                }

                const candidate = candidateByKey.get(prevItem.key);
                if (!candidate || candidate.tier !== "longTerm") {
                    return true;
                }
                let verified: LaneItem | undefined;
                if (lineHash(candidate.line) === prevItem.rawHash) {
                    verified = { ...candidate, order: prevItem.order };
                } else if (candidate.plain && lineHash(candidate.plain.line) === prevItem.rawHash) {
                    verified = {
                        ...candidate,
                        line: candidate.plain.line,
                        tokens: candidate.plain.tokens,
                        order: prevItem.order,
                    };
                }
                if (!verified) {
                    return true;
                }
                matchedKeys.add(prevItem.key);
                if (prevItem.lane !== "required") {
                    pinnedOut.push(verified);
                    if (prevItem.lane === "flow") {
                        committedFlowIds.add(prevItem.id);
                        committedFlowOrderPairs.push({
                            prevOrder: prevItem.order,
                            currentOrder: candidate.order,
                            id: prevItem.id,
                        });
                        if (prevItem.reason === "timeline") {
                            committedFlowFullOrders.push(candidate.order);
                        } else if (prevItem.reason === "recent") {
                            committedFlowTitleOrders.push(candidate.order);
                        }
                    }
                }
            }
            return false;
        };

        longTermInvalidated = validateLongTermItems(
            prevLongTermItems,
            pinnedLongTermOptional,
            matchedLongTermKeys,
            pinnedLongTermSlotKeys,
        );

        if (!longTermInvalidated) {
            const prevRequiredKeys = prevLongTermItems
                .filter((item) => item.lane === "required")
                .toSorted((a, b) => a.order - b.order || byCodePoint(a.id, b.id))
                .map((item) => item.key);
            const currentRequiredKeys = requiredLongTermKeys(reserved);
            if (
                prevRequiredKeys.length !== currentRequiredKeys.length ||
                prevRequiredKeys.some((key, index) => key !== currentRequiredKeys[index])
            ) {
                longTermInvalidated = true;
            }
        }

        for (const reqItem of reserved) {
            if (reqItem.fragments && reqItem.fragments.length > 0) {
                for (const fragment of reqItem.fragments) {
                    const key = placementItemKey(reqItem.lane, reqItem.id, reqItem.reason, fragment.key);
                    if (fragment.tier === "longTerm" && !matchedLongTermKeys.has(key)) {
                        longTermInvalidated = true;
                    }
                }
            } else {
                const key = placementItemKey(reqItem.lane, reqItem.id, reqItem.reason);
                if (reqItem.tier === "longTerm" && !matchedLongTermKeys.has(key)) {
                    longTermInvalidated = true;
                }
            }
        }
    }

    const minCommittedFullOrder = committedFlowFullOrders.length > 0 ? Math.min(...committedFlowFullOrders) : undefined;
    const minCommittedTitleOrder =
        committedFlowTitleOrders.length > 0 ? Math.min(...committedFlowTitleOrders) : undefined;
    const flowBoundary = computePrefixFlowBoundary(spending);

    // Validate committed flow relative order and resolve the previous boundary by stable event id
    // so suppressing or retracting an earlier event never shifts out a newly settled event.
    let resolvedBoundaryOrder: number | undefined;
    let reusedPrefixFlowIds: string[] | undefined;
    if (previous && prevLongTermItems.length > 0 && !longTermInvalidated) {
        const sortedCommittedFlow = committedFlowOrderPairs.toSorted(
            (a, b) => a.prevOrder - b.prevOrder || byCodePoint(a.id, b.id),
        );
        for (let i = 1; i < sortedCommittedFlow.length; i++) {
            if (sortedCommittedFlow[i].currentOrder < sortedCommittedFlow[i - 1].currentOrder) {
                longTermInvalidated = true;
                break;
            }
        }
        if (!longTermInvalidated) {
            if (previous.maxSeenPrefixFlowId !== undefined) {
                const boundaryOrder = flowBoundary.orderById.get(previous.maxSeenPrefixFlowId);
                if (boundaryOrder === undefined) {
                    // Boundary event disappeared or moved out of prefix: safely rebuild.
                    longTermInvalidated = true;
                } else {
                    resolvedBoundaryOrder = boundaryOrder;
                    const prevSeenIds = previous.seenPrefixFlowIds;
                    let firstSurvivingPrevOrder: number | undefined;
                    if (prevSeenIds !== undefined) {
                        let prevSurvivingOrder: number | undefined;
                        for (const seenId of prevSeenIds) {
                            const currentOrder = flowBoundary.orderById.get(seenId);
                            if (currentOrder === undefined) continue;
                            if (
                                currentOrder > boundaryOrder ||
                                (prevSurvivingOrder !== undefined && currentOrder < prevSurvivingOrder)
                            ) {
                                // A previously seen flow candidate inverted order or jumped past the boundary.
                                longTermInvalidated = true;
                                break;
                            }
                            if (firstSurvivingPrevOrder === undefined) {
                                firstSurvivingPrevOrder = currentOrder;
                            }
                            prevSurvivingOrder = currentOrder;
                        }
                    }
                    if (!longTermInvalidated) {
                        const prevSeenSet = prevSeenIds !== undefined ? new Set(prevSeenIds) : undefined;
                        const currentSeenIds: string[] = [];
                        for (const id of flowBoundary.seenIds) {
                            const order = flowBoundary.orderById.get(id)!;
                            if (order <= boundaryOrder) {
                                currentSeenIds.push(id);
                                if (prevSeenSet !== undefined) {
                                    // Distinguish already-seen budget-excluded events from genuine insertions/unsuppressions.
                                    if (
                                        !prevSeenSet.has(id) &&
                                        ((minCommittedFullOrder !== undefined && order >= minCommittedFullOrder) ||
                                            (firstSurvivingPrevOrder !== undefined && order >= firstSurvivingPrevOrder))
                                    ) {
                                        longTermInvalidated = true;
                                        break;
                                    }
                                } else if (
                                    minCommittedFullOrder !== undefined &&
                                    order >= minCommittedFullOrder &&
                                    !committedFlowIds.has(id)
                                ) {
                                    // Fallback when no seen-id snapshot is present.
                                    longTermInvalidated = true;
                                    break;
                                }
                            }
                        }
                        if (
                            !longTermInvalidated &&
                            previous.seenPrefixFlowCount !== undefined &&
                            currentSeenIds.length > previous.seenPrefixFlowCount
                        ) {
                            // An earlier event was inserted before the previous boundary.
                            longTermInvalidated = true;
                        }
                        if (!longTermInvalidated) {
                            // Refresh candidate visibility on reuse so an absent, budget-skipped event
                            // can trigger a rebuild if it returns inside the same stable boundary.
                            reusedPrefixFlowIds = currentSeenIds;
                        }
                    }
                }
            } else if (previous.maxSeenPrefixFlowOrder !== undefined) {
                resolvedBoundaryOrder = previous.maxSeenPrefixFlowOrder;
            }
        }
    }

    const isNewlySettledPrefixFlow = (candidate: LaneItem): boolean => {
        if (!isPrefixTier(candidate.tier)) return false;
        if (committedFlowIds.has(candidate.id)) return false;
        if (resolvedBoundaryOrder !== undefined) {
            return candidate.order > resolvedBoundaryOrder;
        }
        if (minCommittedFullOrder !== undefined) {
            return candidate.order >= minCommittedFullOrder;
        }
        if (minCommittedTitleOrder !== undefined) {
            return candidate.order >= minCommittedTitleOrder;
        }
        return true;
    };

    // Identify newly settled longTerm candidates only; midTerm renders directly into the dynamic slot every turn.
    let stagedLongTermCount = 0;
    let stagedLongTermTokens = 0;
    let newFlowFullCount = 0;
    const stagedFlowFullIds = new Set<string>();
    const stagedFlowIds = new Set<string>();
    const stagedNewSlotKeys = new Set<string>();
    const stagedDeltaSlotKeys = new Set<string>();
    const stagedNewItemKeys = new Set<string>();

    const maxOptionalTokens = Math.max(0, maximum - reservedTokens);
    if (previous && prevLongTermItems.length > 0 && !longTermInvalidated) {
        for (const lane of spending) {
            if (lane.target <= 0) continue;
            if (lane.lane === "flow" && lane.flow?.timeline) {
                for (const candidate of lane.flow.full) {
                    if (!isNewlySettledPrefixFlow(candidate)) continue;
                    const minTokens = candidate.plain
                        ? Math.min(candidate.tokens, candidate.plain.tokens)
                        : candidate.tokens;
                    if (minTokens > maxOptionalTokens) continue;
                    stagedLongTermCount++;
                    stagedLongTermTokens += candidate.tokens;
                    newFlowFullCount++;
                    stagedFlowFullIds.add(candidate.id);
                    stagedFlowIds.add(candidate.id);
                }
            } else if (lane.lane === "flow") {
                for (const candidate of lane.items) {
                    if (!isNewlySettledPrefixFlow(candidate)) continue;
                    if (candidate.tokens > maxOptionalTokens) continue;
                    stagedLongTermCount++;
                    stagedLongTermTokens += candidate.tokens;
                    stagedFlowIds.add(candidate.id);
                }
            } else {
                for (const candidate of lane.items) {
                    if (candidate.tokens > maxOptionalTokens) continue;
                    if (candidate.fragments && candidate.fragments.length > 0) {
                        for (const fragment of candidate.fragments) {
                            if (fragment.tier === "longTerm") {
                                const slotKey = fragmentSlotKey(candidate.lane, candidate.id, fragment.key);
                                if (pinnedLongTermSlotKeys.has(slotKey)) {
                                    const stagedDelta =
                                        candidate.lane === "pages"
                                            ? countedRetained.get(candidate.id)?.stagedDelta
                                            : undefined;
                                    if (stagedDelta) {
                                        stagedLongTermCount++;
                                        stagedLongTermTokens += stagedDelta.tokens;
                                        stagedDeltaSlotKeys.add(slotKey);
                                    }
                                    continue;
                                }
                                stagedLongTermCount++;
                                stagedLongTermTokens += fragment.tokens;
                                stagedNewSlotKeys.add(slotKey);
                            }
                        }
                        continue;
                    }
                    const key = placementItemKey(candidate.lane, candidate.id, candidate.reason);
                    if (candidate.tier === "longTerm") {
                        if (matchedLongTermKeys.has(key)) continue;
                        stagedLongTermCount++;
                        stagedLongTermTokens += candidate.tokens;
                        stagedNewItemKeys.add(key);
                    }
                }
            }
        }
    }

    const totalFlowCount = (previous?.prefixFlowCount ?? 0) + newFlowFullCount;
    const effectiveFlushTokens = Math.min(policy.prefixFlushTokens, Math.max(256, Math.floor(maximum * 0.25)));
    const longTermFlushDue =
        stagedLongTermCount >= policy.prefixFlushItems || stagedLongTermTokens >= effectiveFlushTokens;
    const hasPreviousLongTerm = prevLongTermItems.length > 0;
    const hasRetainedOffStageCharacter =
        countedRetained.size > 0 && [...countedRetained.keys()].some((id) => !currentPagesItemById.has(id));
    const coalesceMode = placementOptions?.coalescePendingLongTerm;
    const coalesceTriggered =
        coalesceMode === "preceding_prefix_changed" ||
        (coalesceMode === "lore_changed" && (stagedLongTermCount > 0 || hasRetainedOffStageCharacter)) ||
        (coalesceMode === "intervening_prefix_changed" && stagedLongTermCount > 0);
    const coalescedFromPreceding =
        policy.coalesceMaintenance &&
        coalesceTriggered &&
        !forceRebuild &&
        previous !== undefined &&
        hasPreviousLongTerm &&
        !longTermInvalidated &&
        !longTermFlushDue &&
        totalFlowCount <= policy.flowHighWaterCount;
    const canTryLongTermReuse =
        !forceRebuild &&
        !coalescedFromPreceding &&
        previous !== undefined &&
        hasPreviousLongTerm &&
        !longTermInvalidated &&
        !longTermFlushDue &&
        totalFlowCount <= policy.flowHighWaterCount;

    const tryFastReuse = async (prev: PlacementSnapshot): Promise<PlacedMemoryCard | undefined> => {
        const pinnedOptional = [...pinnedLongTermOptional];
        const pinnedSlotKeys = pinnedLongTermSlotKeys;
        const pinnedKeySet = new Set(pinnedOptional.map(itemPlacementKey));
        const pinnedOptionalItemKeys = new Set(pinnedOptional.map(itemKey));
        const pinnedFullFlowIds = new Set(
            pinnedOptional.filter((item) => item.lane === "flow" && item.reason === "timeline").map((item) => item.id),
        );
        const stagedCandidateTags = new Set<string>();
        const stageForReuse = (item: LaneItem): LaneItem => {
            if (item.tier === "longTerm") {
                stagedCandidateTags.add(itemTag(item));
                return { ...item, tier: "dynamic" };
            }
            return item;
        };

        const fastSpending: Lane[] = spending.map((lane) => {
            if (lane.lane === "flow" && lane.flow?.timeline) {
                const full = lane.flow.full
                    .filter(
                        (item) =>
                            !pinnedKeySet.has(placementItemKey(item.lane, item.id, item.reason)) &&
                            !committedFlowIds.has(item.id) &&
                            (!isPrefixTier(item.tier) || isNewlySettledPrefixFlow(item)),
                    )
                    .map(stageForReuse);
                const items = lane.items
                    .filter(
                        (item) =>
                            !pinnedKeySet.has(placementItemKey(item.lane, item.id, item.reason)) &&
                            !committedFlowIds.has(item.id) &&
                            (!isPrefixTier(item.tier) || isNewlySettledPrefixFlow(item)),
                    )
                    .map(stageForReuse);
                return { ...lane, items, flow: { ...lane.flow, full } };
            }
            if (lane.lane === "flow") {
                const items = lane.items
                    .filter(
                        (item) =>
                            !pinnedKeySet.has(placementItemKey(item.lane, item.id, item.reason)) &&
                            !committedFlowIds.has(item.id) &&
                            (!isPrefixTier(item.tier) || isNewlySettledPrefixFlow(item)),
                    )
                    .map(stageForReuse);
                return { ...lane, items };
            }
            const items = lane.items.flatMap((item): LaneItem[] => {
                if (item.fragments && item.fragments.length > 0) {
                    const remaining = item.fragments
                        .filter((fragment) => !pinnedSlotKeys.has(fragmentSlotKey(item.lane, item.id, fragment.key)))
                        .map((fragment) => {
                            if (fragment.tier === "longTerm") {
                                stagedCandidateTags.add(fragment.tag);
                                return { ...fragment, tier: "dynamic" as const };
                            }
                            return fragment;
                        });
                    const stagedDelta =
                        item.lane === "pages" && pinnedSlotKeys.has(fragmentSlotKey(item.lane, item.id, "longTerm"))
                            ? countedRetained.get(item.id)?.stagedDelta
                            : undefined;
                    if (stagedDelta) {
                        stagedCandidateTags.add(stagedDelta.tag);
                        remaining.push(stagedDelta);
                    }
                    if (remaining.length === 0) return [];
                    const tokens = remaining.reduce((sum, fragment) => sum + fragment.tokens, 0);
                    return [{ ...item, tier: "dynamic", tokens, fragments: remaining }];
                }
                if (pinnedKeySet.has(placementItemKey(item.lane, item.id, item.reason))) return [];
                return [stageForReuse(item)];
            });
            return { ...lane, items };
        });

        const fastSpendingKeys = new Set(
            fastSpending.flatMap((lane) => [...lane.items, ...(lane.flow?.full ?? [])].map(itemKey)),
        );
        const seenPreAdmitted = new Set<string>();
        const preAdmittedForSpend = pinnedOptional.filter((item) => {
            const key = itemKey(item);
            if (fastSpendingKeys.has(key) || seenPreAdmitted.has(key)) return false;
            seenPreAdmitted.add(key);
            return true;
        });

        const fastHeadings = collectFrameHeadings(fastSpending);
        const fastFrameCost = await cardFrameTokens(tokenizer, [...reserved, ...pinnedOptional], fastHeadings, frame);
        const remainingBudget = maximum - fastFrameCost;
        const neededDynamicCore = computeNeededDynamicCore(fastSpending, preAdmittedForSpend, pinnedFullFlowIds);

        if (remainingBudget >= 0 && remainingBudget >= neededDynamicCore) {
            const {
                included: admittedDynamic,
                excluded: rawExcluded,
                spend,
            } = spendLanes({
                maximum: remainingBudget,
                lanes: fastSpending,
                preAdmitted: preAdmittedForSpend,
            });
            const excluded = rawExcluded.filter((entry) => !pinnedOptionalItemKeys.has(itemKey(entry)));

            // Verify newly settled full flow items were not dropped due to pinned prefix pressure.
            const admittedFlowFullIds = new Set(
                admittedDynamic
                    .filter((item) => item.lane === "flow" && item.reason === "timeline")
                    .map((item) => item.id),
            );
            let stagedFlowDropped = false;
            for (const id of stagedFlowFullIds) {
                if (!admittedFlowFullIds.has(id)) {
                    stagedFlowDropped = true;
                    break;
                }
            }

            if (!stagedFlowDropped) {
                for (const pinned of pinnedOptional) {
                    const row = spend.find((entry) => entry.lane === pinned.lane);
                    if (row) row.spent += pinned.tokens;
                }
                if (required) {
                    spend.unshift({ lane: "required", target: required.target, spent: reservedTokens });
                }

                const pinnedCount = reserved.length + pinnedOptional.length;
                const included = stabilizeLaneOrders(
                    [...reserved, ...pinnedOptional, ...admittedDynamic],
                    prev.laneOrders,
                    pinnedKeySet,
                );

                while (included.length > 0) {
                    const parts = renderCardParts(included, frame);
                    const whole = await cardPartsTokens(tokenizer, parts);
                    if (whole <= maximum) {
                        const stagedLongTermTags: string[] = [];
                        for (const entry of included) {
                            if (entry.fragments && entry.fragments.length > 0) {
                                for (const fragment of entry.fragments) {
                                    if (stagedCandidateTags.has(fragment.tag)) {
                                        stagedLongTermTags.push(fragment.tag);
                                    }
                                }
                            } else {
                                const tag = itemTag(entry);
                                if (stagedCandidateTags.has(tag)) {
                                    stagedLongTermTags.push(tag);
                                }
                            }
                        }
                        return {
                            type: "card",
                            ...parts,
                            tokens: whole,
                            ...toManifestWithFragments(included, true),
                            excluded,
                            spend,
                            admitted: included,
                            hadPreviousLongTerm: true,
                            ...(stagedLongTermTags.length > 0 ? { stagedLongTermTags } : {}),
                            placement: buildPlacementSnapshot(
                                included,
                                false,
                                prev.compactionCount,
                                now,
                                prev,
                                undefined,
                                cacheExpiryEstimate,
                                {
                                    longTermRebuilt: false,
                                    ...(reusedPrefixFlowIds !== undefined ? { reusedPrefixFlowIds } : {}),
                                    rebuildScope: "none",
                                    rebuildReason: "none",
                                },
                            ),
                        };
                    }
                    // Never trim pinned prefix items or newly settled staged full flow items on the fast path;
                    // fall through to batch compaction instead so newer settled events are never lost behind older pinned items.
                    if (included.length <= pinnedCount) {
                        break;
                    }
                    const tail = included.at(-1)!;
                    if (tail.lane === "flow" && tail.reason === "timeline" && stagedFlowFullIds.has(tail.id)) {
                        break;
                    }
                    const popped = included.pop()!;
                    if (!pinnedOptionalItemKeys.has(itemKey(popped))) {
                        excluded.push({ id: popped.id, kind: popped.kind, lane: popped.lane, reason: "budget" });
                    }
                    spend.find((row) => row.lane === popped.lane)!.spent -= popped.tokens;
                }
            }
        }
        return undefined;
    };

    let fellBackForBudget = false;
    if (canTryLongTermReuse) {
        const reused = await tryFastReuse(previous);
        if (reused) {
            return reused;
        }
        fellBackForBudget = true;
    }

    const rebuildReason: PlacementRebuildReason =
        !previous || !hasPreviousLongTerm
            ? "initial"
            : forceRebuild
              ? cacheExpiryEstimate?.expired
                  ? "ttl_expired"
                  : "forced"
              : longTermInvalidated
                ? "longTerm_changed"
                : totalFlowCount > policy.flowHighWaterCount
                  ? "flow_high_water"
                  : longTermFlushDue
                    ? "longTerm_flush"
                    : coalescedFromPreceding
                      ? stagedLongTermCount > 0
                          ? "longTerm_flush"
                          : "forced"
                      : fellBackForBudget
                        ? "budget_pressure"
                        : "longTerm_changed";

    // Batch compaction / rebuild path (longTerm rebuild).
    const flowLane = spending.find(({ lane }) => lane === "flow");
    const evictFlowToLowWater =
        flowLane?.flow?.timeline === true &&
        ((forceRebuild && flowLane.flow.full.length > policy.flowLowWaterCount) ||
            (!previous && flowLane.flow.full.length >= policy.flowHighWaterCount) ||
            totalFlowCount > policy.flowHighWaterCount ||
            (longTermInvalidated && flowLane.flow.full.length >= policy.flowHighWaterCount) ||
            (policy.coalesceMaintenance &&
                !coalescedFromPreceding &&
                previous !== undefined &&
                flowLane.flow.full.length > policy.flowLowWaterCount));
    const keepFlowFloor =
        !evictFlowToLowWater &&
        flowLane?.flow?.timeline === true &&
        previous !== undefined &&
        !longTermInvalidated &&
        flowLane.flow.full.length >= policy.flowHighWaterCount &&
        minCommittedFullOrder !== undefined;

    const compactSpending: Lane[] = spending.map((lane) => {
        if (lane.lane !== "flow" || !lane.flow?.timeline) return lane;
        if (evictFlowToLowWater) {
            return { ...lane, flow: { ...lane.flow, full: lane.flow.full.slice(0, policy.flowLowWaterCount) } };
        }
        if (keepFlowFloor) {
            return {
                ...lane,
                flow: { ...lane.flow, full: lane.flow.full.filter((item) => item.order >= minCommittedFullOrder!) },
            };
        }
        return lane;
    });

    const compactHeadings = collectFrameHeadings(compactSpending);
    const compactFrameCost = await cardFrameTokens(tokenizer, reserved, compactHeadings, frame);
    const hasPrefixCandidates = compactSpending.some(
        (lane) =>
            lane.target > 0 &&
            (lane.items.some(hasPrefixContent) ||
                (lane.flow?.timeline === true && lane.flow.full.some(hasPrefixContent))),
    );
    const spendBudget = maximum - compactFrameCost;
    const compactToLowWater = hasPrefixCandidates && !coalescedFromPreceding;
    const lowWaterSpend = spendBudget > 0 ? Math.floor(spendBudget * policy.lowWaterRatio) : 0;
    const lowWaterMax = compactFrameCost + lowWaterSpend;
    const extensionMaximum = compactToLowWater ? Math.min(spendBudget, lowWaterSpend) : spendBudget;

    let {
        included: admitted,
        excluded,
        spend,
    } = spendLanes({
        maximum: spendBudget,
        extensionMaximum,
        lanes: compactSpending,
    });

    const flowEvicted = evictFlowToLowWater && (flowLane?.flow?.full.length ?? 0) > policy.flowLowWaterCount;
    const flowTrimResult = compactToLowWater
        ? trimOverflowPrefixFlow(admitted, excluded, spend, compactFrameCost, lowWaterMax)
        : { trimmedAny: false, trimmedItems: [] as LaneItem[] };
    const flowOverflowTrimmed = flowTrimResult.trimmedAny;

    if (flowOverflowTrimmed) {
        const survivingFullFlowIds = new Set(
            admitted.filter((item) => item.lane === "flow" && item.reason === "timeline").map((item) => item.id),
        );
        const trimmedTitleIds = new Set(
            flowTrimResult.trimmedItems.filter((item) => item.reason !== "timeline").map((item) => item.id),
        );
        const trimmedSpending: Lane[] = compactSpending.map((lane) => {
            if (lane.lane !== "flow") return lane;
            const items =
                trimmedTitleIds.size > 0 ? lane.items.filter((item) => !trimmedTitleIds.has(item.id)) : lane.items;
            if (!lane.flow?.timeline) {
                return { ...lane, items };
            }
            return {
                ...lane,
                items,
                flow: {
                    ...lane.flow,
                    full: lane.flow.full.filter((item) => survivingFullFlowIds.has(item.id)),
                },
            };
        });
        const reselected = spendLanes({
            maximum: spendBudget,
            extensionMaximum,
            lanes: trimmedSpending,
        });
        admitted = reselected.included;
        excluded = reselected.excluded;
        spend = reselected.spend;
        const admittedEventIds = new Set(
            admitted
                .filter((item) => item.lane === "events" || (item.lane === "flow" && item.reason === "timeline"))
                .map((item) => item.id),
        );
        const admittedFlowKeys = new Set(admitted.filter((item) => item.lane === "flow").map(itemKey));
        const existingFlowExcluded = new Set(excluded.filter((item) => item.lane === "flow").map((item) => item.id));
        for (const trimmed of flowTrimResult.trimmedItems) {
            if (
                !admittedEventIds.has(trimmed.id) &&
                !admittedFlowKeys.has(itemKey(trimmed)) &&
                !existingFlowExcluded.has(trimmed.id)
            ) {
                excluded.push({ id: trimmed.id, kind: trimmed.kind, lane: trimmed.lane, reason: "budget" });
                existingFlowExcluded.add(trimmed.id);
            }
        }
    }

    const included = stabilizeLaneOrders([...reserved, ...admitted], previous?.laneOrders);
    if (required) {
        spend.unshift({ lane: "required", target: required.target, spent: reservedTokens });
    }

    const hadLongTerm = hasPreviousLongTerm;
    const nextCompactionCount = hadLongTerm ? previous!.compactionCount + 1 : (previous?.compactionCount ?? 0);
    const prevLongTermHashBySlot = new Map<string, string>();
    for (const prevItem of prevLongTermItems) {
        if (prevItem.fragment !== undefined) {
            prevLongTermHashBySlot.set(
                fragmentSlotKey(prevItem.lane, prevItem.id, prevItem.fragment),
                prevItem.rawHash,
            );
        }
    }
    const hasPromotedStagedItem = (nextPrefixItems: readonly CommittedPrefixItem[]): boolean =>
        nextPrefixItems.some((item) => {
            if (item.lane === "flow") {
                return stagedFlowIds.has(item.id);
            }
            if (item.fragment !== undefined) {
                const slotKey = fragmentSlotKey(item.lane, item.id, item.fragment);
                if (stagedNewSlotKeys.has(slotKey)) return true;
                if (stagedDeltaSlotKeys.has(slotKey)) {
                    return prevLongTermHashBySlot.get(slotKey) !== item.rawHash;
                }
                return false;
            }
            return stagedNewItemKeys.has(item.key);
        });

    while (included.length > 0) {
        const parts = renderCardParts(included, frame);
        const whole = await cardPartsTokens(tokenizer, parts);
        if (whole <= maximum) {
            const hasLongTerm = parts.hasLongTermItems === true;
            const longTermRebuilt = hasLongTerm || hadLongTerm;
            const rebuilt = longTermRebuilt;
            const rebuildScope: PlacementRebuildScope = longTermRebuilt ? "longTerm" : "none";
            const placement = buildPlacementSnapshot(
                included,
                rebuilt,
                nextCompactionCount,
                now,
                previous,
                flowBoundary,
                cacheExpiryEstimate,
                {
                    longTermRebuilt,
                    rebuildScope,
                    rebuildReason: rebuilt ? rebuildReason : "none",
                },
            );
            if (
                coalescedFromPreceding &&
                coalesceMode === "intervening_prefix_changed" &&
                previous !== undefined &&
                !hasPromotedStagedItem(placement.prefixItems)
            ) {
                const reused = await tryFastReuse(previous);
                if (reused) {
                    return reused;
                }
            }
            return {
                type: "card",
                ...parts,
                tokens: whole,
                ...toManifestWithFragments(included, true),
                excluded,
                spend,
                admitted: included,
                hadPreviousLongTerm: hadLongTerm,
                ...(coalescedFromPreceding ? { precedingCacheCoalesced: true } : {}),
                placement,
                ...(rebuilt && previous && hadLongTerm
                    ? {
                          placementRebuildDetail: computeRebuildDetail(
                              previous,
                              placement.prefixItems,
                              flowEvicted || flowOverflowTrimmed,
                          ),
                      }
                    : {}),
            };
        }
        const { id, kind, lane, tokens } = included.pop()!;
        excluded.push({ id, kind, lane, reason: "budget" });
        spend.find((row) => row.lane === lane)!.spent -= tokens;
    }

    if (coalescedFromPreceding && coalesceMode === "intervening_prefix_changed" && previous !== undefined) {
        const reused = await tryFastReuse(previous);
        if (reused) {
            return reused;
        }
    }

    const emptyPlacement = buildPlacementSnapshot(
        [],
        hadLongTerm,
        nextCompactionCount,
        now,
        previous,
        flowBoundary,
        cacheExpiryEstimate,
        {
            longTermRebuilt: hadLongTerm,
            rebuildScope: hadLongTerm ? "longTerm" : "none",
            rebuildReason: hadLongTerm ? rebuildReason : "none",
        },
    );
    return {
        type: "card",
        stable: "",
        volatile: "",
        tokens: 0,
        hasPrefixItems: false,
        hasLongTermItems: false,
        hasMidTermItems: false,
        items: [],
        excluded,
        spend,
        hadPreviousLongTerm: hadLongTerm,
        ...(coalescedFromPreceding ? { precedingCacheCoalesced: true } : {}),
        placement: emptyPlacement,
        ...(hadLongTerm && previous
            ? {
                  placementRebuildDetail: computeRebuildDetail(
                      previous,
                      emptyPlacement.prefixItems,
                      flowEvicted || flowOverflowTrimmed,
                  ),
              }
            : {}),
    };
}
