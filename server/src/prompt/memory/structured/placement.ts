import type { MemoryManifestItem, MemoryManifestLane } from "../../../../../shared/structuredMemory.ts";
import type { MemoryTokenizer } from "../host.ts";
import {
    buildMemoryCard,
    cardFrameTokens,
    cardPartsTokens,
    checkRequiredLane,
    collectFrameHeadings,
    countCardLanes,
    renderCardParts,
    type CardFrame,
    type CardInput,
    type MemoryCard,
    type RequiredOverLimit,
} from "./card.ts";
import {
    itemKey,
    spendLanes,
    type ExcludedItem,
    type Lane,
    type LaneItem,
    type LaneSpend,
    type MemoryTier,
} from "./lanes.ts";
import {
    lineHash,
    placementItemKey,
    resolvePlacementPolicy,
    type CommittedPrefixItem,
    type PlacementPolicy,
    type PlacementSnapshot,
} from "./placementState.ts";

/**
 * Separates memory output placement from retrieval selection:
 *
 * - Output order stabilization: non-chronological lanes (`pages`, `threads`, `evidence`) keep the
 *   previous relative order for retained items and append newly admitted items at the end in
 *   deterministic selection rank order. Chronological lanes (`flow`, `events`) keep chronological
 *   order, and `required` keeps scene / stored `always` order.
 * - Committed prefix reuse: when `volatileBeforeLastUser` and placement are enabled, verified
 *   `longTerm` / `midTerm` prefix items stay pinned verbatim in `stable` across turns while newly
 *   settled optional prefix candidates are temporarily staged into `volatile` until a batch flush
 *   threshold, count high-water mark, invalidation, or dynamic headroom pressure triggers compaction.
 * - Batch compaction: rebuilds the prefix to a low-water token target (`lowWaterRatio`) and flow
 *   count low-water mark (`flowLowWaterCount`) so subsequent turns have headroom without 1-by-1 churn.
 */

export type PlacementOptions = {
    previous?: PlacementSnapshot;
    policy?: Partial<PlacementPolicy>;
};

export type PlacedMemoryCard = MemoryCard & {
    placement?: PlacementSnapshot;
};

const STABILIZED_LANES: readonly MemoryManifestLane[] = ["pages", "threads", "evidence"];
const byCodePoint = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function isPrefixTier(tier?: MemoryTier): tier is "longTerm" | "midTerm" {
    return tier === "longTerm" || tier === "midTerm";
}

function toManifestItems(included: readonly LaneItem[]): MemoryManifestItem[] {
    return included.map(({ id, kind, lane, reason, tokens, slots }) => ({
        id,
        kind,
        lane,
        reason,
        tokens,
        verified: false,
        ...(slots ? { slots } : {}),
    }));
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

        const laneEntries: { index: number; item: LaneItem }[] = [];
        items.forEach((item, index) => {
            if (item.lane !== lane) return;
            if (pinnedKeys?.has(placementItemKey(item.lane, item.id, item.reason))) return;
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

        let nextOrder = 0;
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

function buildPlacementSnapshot(
    included: readonly LaneItem[],
    rebuilt: boolean,
    compactionCount: number,
    previous?: PlacementSnapshot,
    maxSeenPrefixFlowOrder?: number,
): PlacementSnapshot {
    const laneOrders = extractLaneOrders(included);
    if (!rebuilt && previous) {
        return {
            prefixItems: previous.prefixItems,
            laneOrders,
            prefixTokens: previous.prefixTokens,
            prefixFlowCount: previous.prefixFlowCount,
            ...(previous.maxSeenPrefixFlowOrder !== undefined
                ? { maxSeenPrefixFlowOrder: previous.maxSeenPrefixFlowOrder }
                : {}),
            committedAt: 0,
            compactionCount: previous.compactionCount,
            rebuilt: false,
        };
    }

    const prefixItems: CommittedPrefixItem[] = [];
    for (const item of included) {
        if (!isPrefixTier(item.tier)) continue;
        prefixItems.push({
            key: placementItemKey(item.lane, item.id, item.reason),
            id: item.id,
            lane: item.lane,
            tier: item.tier,
            reason: item.reason,
            rawHash: lineHash(item.line),
            tokens: item.tokens,
            order: item.order,
        });
    }
    const prefixTokens = prefixItems.reduce((sum, item) => sum + item.tokens, 0);
    const prefixFlowCount = prefixItems.filter((item) => item.lane === "flow" && item.reason === "timeline").length;
    return {
        prefixItems,
        laneOrders,
        prefixTokens,
        prefixFlowCount,
        ...(maxSeenPrefixFlowOrder !== undefined ? { maxSeenPrefixFlowOrder } : {}),
        committedAt: 0,
        compactionCount,
        rebuilt,
    };
}

function computeMaxSeenPrefixFlowOrder(lanes: readonly Lane[]): number | undefined {
    let maxOrder: number | undefined;
    for (const lane of lanes) {
        if (lane.lane !== "flow" || lane.target <= 0) continue;
        const candidates = lane.flow?.timeline ? [...lane.flow.full, ...lane.items] : lane.items;
        for (const candidate of candidates) {
            if (!isPrefixTier(candidate.tier)) continue;
            if (maxOrder === undefined || candidate.order > maxOrder) {
                maxOrder = candidate.order;
            }
        }
    }
    return maxOrder;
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
): void {
    let estimatedWhole = compactFrameCost + admitted.reduce((sum, item) => sum + item.tokens, 0);
    if (estimatedWhole <= lowWaterMax) return;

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
    for (const candidate of trimmable) {
        if (estimatedWhole <= lowWaterMax) break;
        const index = admitted.indexOf(candidate);
        if (index < 0) continue;
        admitted.splice(index, 1);
        excluded.push({ id: candidate.id, kind: candidate.kind, lane: candidate.lane, reason: "budget" });
        if (spendRow) spendRow.spent -= candidate.tokens;
        estimatedWhole -= candidate.tokens;
    }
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

    if (!policy.enabled) {
        return buildMemoryCard(tokenizer, cardInput);
    }

    const { maximum, lanes, storyDate, currentTurn, volatileBeforeLastUser } = cardInput;
    const frame: CardFrame = {
        timeline: lanes.some(({ lane, flow }) => lane === "flow" && flow?.timeline),
        storyDate,
        currentTurn,
        volatileBeforeLastUser,
    };

    const counted = await countCardLanes(tokenizer, lanes);
    const checked = await checkRequiredLane(tokenizer, counted, maximum, frame);
    if ("type" in checked) {
        return checked;
    }
    const { required, reserved, reservedTokens } = checked;
    const spending = counted.filter((lane) => lane !== required);

    // Non-split mode: no prefix pinning, but keep non-chronological lane output order stabilized.
    if (!volatileBeforeLastUser) {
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
                    items: toManifestItems(included),
                    excluded,
                    spend,
                    placement: {
                        prefixItems: [],
                        laneOrders: extractLaneOrders(included),
                        prefixTokens: 0,
                        prefixFlowCount: 0,
                        committedAt: 0,
                        compactionCount: previous?.compactionCount ?? 0,
                        rebuilt: false,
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
                committedAt: 0,
                compactionCount: previous?.compactionCount ?? 0,
                rebuilt: false,
            },
        };
    }

    // Build lookup of current eligible candidates for per-item prefix re-verification.
    const candidateByKey = new Map<string, LaneItem>();
    for (const item of reserved) {
        candidateByKey.set(placementItemKey(item.lane, item.id, item.reason), item);
    }
    for (const lane of spending) {
        if (lane.target <= 0) continue;
        for (const item of lane.items) {
            candidateByKey.set(placementItemKey(item.lane, item.id, item.reason), item);
        }
        if (lane.flow?.timeline) {
            for (const item of lane.flow.full) {
                candidateByKey.set(placementItemKey(item.lane, item.id, item.reason), item);
            }
        }
    }

    let prefixInvalidated = false;
    const pinnedOptional: LaneItem[] = [];
    const committedFlowIds = new Set<string>();
    const committedFlowFullOrders: number[] = [];
    const committedFlowTitleOrders: number[] = [];
    const prevKeySet = new Set<string>();

    if (previous && previous.prefixItems.length > 0) {
        for (const prevItem of previous.prefixItems) {
            prevKeySet.add(prevItem.key);
            const candidate = candidateByKey.get(prevItem.key);
            if (!candidate || !isPrefixTier(candidate.tier) || candidate.tier !== prevItem.tier) {
                prefixInvalidated = true;
                break;
            }
            if (prevItem.lane === "required" && candidate.order !== prevItem.order) {
                prefixInvalidated = true;
                break;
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
                prefixInvalidated = true;
                break;
            }
            if (prevItem.lane !== "required") {
                pinnedOptional.push(verified);
                if (prevItem.lane === "flow") {
                    committedFlowIds.add(prevItem.id);
                    if (prevItem.reason === "timeline") {
                        committedFlowFullOrders.push(candidate.order);
                    } else if (prevItem.reason === "recent") {
                        committedFlowTitleOrders.push(candidate.order);
                    }
                }
            }
        }
        if (!prefixInvalidated) {
            for (const reqItem of reserved) {
                if (
                    isPrefixTier(reqItem.tier) &&
                    !prevKeySet.has(placementItemKey(reqItem.lane, reqItem.id, reqItem.reason))
                ) {
                    prefixInvalidated = true;
                    break;
                }
            }
        }
    }

    const minCommittedFullOrder = committedFlowFullOrders.length > 0 ? Math.min(...committedFlowFullOrders) : undefined;
    const minCommittedTitleOrder =
        committedFlowTitleOrders.length > 0 ? Math.min(...committedFlowTitleOrders) : undefined;
    const maxSeenPrefixFlowOrder = computeMaxSeenPrefixFlowOrder(spending);

    const isNewlySettledPrefixFlow = (candidate: LaneItem): boolean => {
        if (!isPrefixTier(candidate.tier)) return false;
        if (committedFlowIds.has(candidate.id)) return false;
        if (previous?.maxSeenPrefixFlowOrder !== undefined) {
            return candidate.order > previous.maxSeenPrefixFlowOrder;
        }
        if (minCommittedFullOrder !== undefined) {
            return candidate.order >= minCommittedFullOrder;
        }
        if (minCommittedTitleOrder !== undefined) {
            return candidate.order >= minCommittedTitleOrder;
        }
        return true;
    };

    // Identify newly settled optional prefix candidates since the last committed prefix.
    let stagedCount = 0;
    let stagedTokens = 0;
    let newFlowFullCount = 0;
    const stagedFlowFullIds = new Set<string>();

    if (previous && previous.prefixItems.length > 0 && !prefixInvalidated) {
        for (const lane of spending) {
            if (lane.target <= 0) continue;
            if (lane.lane === "flow" && lane.flow?.timeline) {
                for (const candidate of lane.flow.full) {
                    if (!isNewlySettledPrefixFlow(candidate)) continue;
                    stagedCount++;
                    stagedTokens += candidate.tokens;
                    newFlowFullCount++;
                    stagedFlowFullIds.add(candidate.id);
                }
            } else if (lane.lane === "flow") {
                for (const candidate of lane.items) {
                    if (!isNewlySettledPrefixFlow(candidate)) continue;
                    stagedCount++;
                    stagedTokens += candidate.tokens;
                }
            } else {
                for (const candidate of lane.items) {
                    if (!isPrefixTier(candidate.tier)) continue;
                    if (prevKeySet.has(placementItemKey(candidate.lane, candidate.id, candidate.reason))) continue;
                    stagedCount++;
                    stagedTokens += candidate.tokens;
                }
            }
        }
    }

    const totalFlowCount = (previous?.prefixFlowCount ?? 0) + newFlowFullCount;
    const effectiveFlushTokens = Math.min(policy.prefixFlushTokens, Math.max(256, Math.floor(maximum * 0.25)));

    const canTryFastReuse =
        previous !== undefined &&
        previous.prefixItems.length > 0 &&
        !prefixInvalidated &&
        stagedCount < policy.prefixFlushItems &&
        stagedTokens < effectiveFlushTokens &&
        totalFlowCount <= policy.flowHighWaterCount;

    if (canTryFastReuse) {
        const pinnedKeySet = new Set(pinnedOptional.map((item) => placementItemKey(item.lane, item.id, item.reason)));
        const pinnedFullFlowIds = new Set(
            pinnedOptional.filter((item) => item.lane === "flow" && item.reason === "timeline").map((item) => item.id),
        );
        const stageDynamic = (item: LaneItem): LaneItem =>
            isPrefixTier(item.tier) ? { ...item, tier: "dynamic" } : item;

        const fastSpending: Lane[] = spending.map((lane) => {
            if (lane.lane === "flow" && lane.flow?.timeline) {
                const full = lane.flow.full
                    .filter(
                        (item) =>
                            !pinnedKeySet.has(placementItemKey(item.lane, item.id, item.reason)) &&
                            !committedFlowIds.has(item.id) &&
                            (!isPrefixTier(item.tier) || isNewlySettledPrefixFlow(item)),
                    )
                    .map(stageDynamic);
                const items = lane.items
                    .filter(
                        (item) =>
                            !pinnedKeySet.has(placementItemKey(item.lane, item.id, item.reason)) &&
                            !committedFlowIds.has(item.id) &&
                            (!isPrefixTier(item.tier) || isNewlySettledPrefixFlow(item)),
                    )
                    .map(stageDynamic);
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
                    .map(stageDynamic);
                return { ...lane, items };
            }
            const items = lane.items
                .filter((item) => !pinnedKeySet.has(placementItemKey(item.lane, item.id, item.reason)))
                .map(stageDynamic);
            return { ...lane, items };
        });

        const fastHeadings = collectFrameHeadings(fastSpending);
        const fastFrameCost = await cardFrameTokens(tokenizer, [...reserved, ...pinnedOptional], fastHeadings, frame);
        const remainingBudget = maximum - fastFrameCost;
        const neededDynamicCore = computeNeededDynamicCore(fastSpending, pinnedOptional, pinnedFullFlowIds);

        if (remainingBudget >= 0 && remainingBudget >= neededDynamicCore) {
            const {
                included: admittedDynamic,
                excluded,
                spend,
            } = spendLanes({
                maximum: remainingBudget,
                lanes: fastSpending,
                preAdmitted: pinnedOptional,
            });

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
                    previous.laneOrders,
                    pinnedKeySet,
                );

                let fastFits = false;
                while (included.length > 0) {
                    const parts = renderCardParts(included, frame);
                    const whole = await cardPartsTokens(tokenizer, parts);
                    if (whole <= maximum) {
                        fastFits = true;
                        return {
                            type: "card",
                            ...parts,
                            tokens: whole,
                            items: toManifestItems(included),
                            excluded,
                            spend,
                            placement: buildPlacementSnapshot(included, false, previous.compactionCount, previous),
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
                    const { id, kind, lane, tokens } = included.pop()!;
                    excluded.push({ id, kind, lane, reason: "budget" });
                    spend.find((row) => row.lane === lane)!.spent -= tokens;
                }
                if (fastFits) {
                    // Unreachable: handled by return above.
                }
            }
        }
    }

    // Batch compaction / rebuild path.
    const flowLane = spending.find(({ lane }) => lane === "flow");
    const evictFlowToLowWater =
        flowLane?.flow?.timeline === true &&
        ((!previous && flowLane.flow.full.length >= policy.flowHighWaterCount) ||
            totalFlowCount > policy.flowHighWaterCount ||
            (prefixInvalidated && flowLane.flow.full.length >= policy.flowHighWaterCount));
    const keepFlowFloor =
        !evictFlowToLowWater &&
        flowLane?.flow?.timeline === true &&
        previous !== undefined &&
        !prefixInvalidated &&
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
            (lane.items.some((item) => isPrefixTier(item.tier)) ||
                (lane.flow?.timeline === true && lane.flow.full.some((item) => isPrefixTier(item.tier)))),
    );
    const spendBudget = maximum - compactFrameCost;
    const lowWaterSpend = spendBudget > 0 ? Math.floor(spendBudget * policy.lowWaterRatio) : 0;
    const lowWaterMax = compactFrameCost + lowWaterSpend;
    const extensionMaximum = hasPrefixCandidates ? Math.min(spendBudget, lowWaterSpend) : spendBudget;

    const {
        included: admitted,
        excluded,
        spend,
    } = spendLanes({
        maximum: spendBudget,
        extensionMaximum,
        lanes: compactSpending,
    });

    if (hasPrefixCandidates) {
        trimOverflowPrefixFlow(admitted, excluded, spend, compactFrameCost, lowWaterMax);
    }

    const included = stabilizeLaneOrders([...reserved, ...admitted], previous?.laneOrders);
    if (required) {
        spend.unshift({ lane: "required", target: required.target, spent: reservedTokens });
    }

    const hadPrefix = (previous?.prefixItems.length ?? 0) > 0;
    const nextCompactionCount = hadPrefix ? previous!.compactionCount + 1 : (previous?.compactionCount ?? 0);

    while (included.length > 0) {
        const parts = renderCardParts(included, frame);
        const whole = await cardPartsTokens(tokenizer, parts);
        if (whole <= maximum) {
            const hasPrefix = included.some((item) => isPrefixTier(item.tier));
            const rebuilt = hasPrefix || hadPrefix;
            return {
                type: "card",
                ...parts,
                tokens: whole,
                items: toManifestItems(included),
                excluded,
                spend,
                placement: buildPlacementSnapshot(
                    included,
                    rebuilt,
                    nextCompactionCount,
                    previous,
                    maxSeenPrefixFlowOrder,
                ),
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
        placement: buildPlacementSnapshot([], hadPrefix, nextCompactionCount, previous, maxSeenPrefixFlowOrder),
    };
}
