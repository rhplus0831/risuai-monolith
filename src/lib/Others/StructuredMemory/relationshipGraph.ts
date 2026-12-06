import type {
    StructuredMemoryFindHit,
    StructuredMemoryRelationshipEvent,
} from "../../../../shared/structuredMemory.ts";

/** Both callers supply newest-first events; source positions take precedence over input order. */
export type RelationshipInput = StructuredMemoryRelationshipEvent | Extract<StructuredMemoryFindHit, { kind: "event" }>;
export type RelationshipMeta = { title: string; type: string; missing?: boolean };
export type ResolveRelationshipMeta = (id: string) => RelationshipMeta | undefined;
export type RelationshipDirection = "all" | "out" | "in" | "mutual";
export type RelationshipSort = "recent" | "count" | "name";
export type RelationshipShift = StructuredMemoryRelationshipEvent["shifts"][number] & {
    eventId: string;
    eventTitle: string;
    sourceIndex: number | null;
    storyTime: string;
    grade: number | null;
    order: number;
};
export type CounterpartyGroup = {
    other: string;
    meta: RelationshipMeta;
    latestOut: RelationshipShift | null;
    latestIn: RelationshipShift | null;
    mutual: boolean;
    /** Newest first, including shifts within an event in their stored order. */
    history: RelationshipShift[];
    newestOrder: number;
};

export function relationshipMeta(id: string, resolveMeta: ResolveRelationshipMeta): RelationshipMeta {
    return resolveMeta(id) ?? { title: id, type: "", missing: true };
}

function flattenShifts(events: readonly RelationshipInput[]): RelationshipShift[] {
    return events
        .toSorted((a, b) => (b.sourceIndex ?? -Infinity) - (a.sourceIndex ?? -Infinity))
        .flatMap((event, order) => {
            const fields = "shifts" in event ? event : event.mention;
            return (fields?.shifts ?? []).map((shift) => ({
                ...shift,
                eventId: event.id,
                eventTitle: event.title,
                sourceIndex: event.sourceIndex,
                storyTime: fields?.storyTime ?? "",
                grade: fields?.grade ?? null,
                order,
            }));
        });
}

export function groupPageShifts(
    pageId: string,
    events: readonly RelationshipInput[],
    resolveMeta: ResolveRelationshipMeta,
): CounterpartyGroup[] {
    const groups = new Map<string, CounterpartyGroup>();
    for (const shift of flattenShifts(events)) {
        if (shift.from !== pageId && shift.to !== pageId) continue;
        const other = shift.from === pageId ? shift.to : shift.from;
        let group = groups.get(other);
        if (!group) {
            group = {
                other,
                meta: relationshipMeta(other, resolveMeta),
                latestOut: null,
                latestIn: null,
                mutual: false,
                history: [],
                newestOrder: shift.order,
            };
            groups.set(other, group);
        }
        if (shift.from === pageId) group.latestOut ??= shift;
        if (shift.to === pageId) group.latestIn ??= shift;
        group.mutual = other !== pageId && group.latestOut !== null && group.latestIn !== null;
        group.history.push(shift);
    }
    return [...groups.values()];
}

export function filterCounterpartyGroups(
    groups: readonly CounterpartyGroup[],
    {
        direction = "all",
        onlyCharacters = false,
        query = "",
    }: {
        direction?: RelationshipDirection;
        onlyCharacters?: boolean;
        query?: string;
    },
): CounterpartyGroup[] {
    const q = query.trim().toLocaleLowerCase();
    return groups.filter(
        (group) =>
            (!onlyCharacters || group.meta.type === "character") &&
            (!q || group.meta.title.toLocaleLowerCase().includes(q)) &&
            (direction === "all" ||
                (direction === "out" && group.latestOut !== null) ||
                (direction === "in" && group.latestIn !== null) ||
                (direction === "mutual" && group.mutual)),
    );
}

export function sortCounterpartyGroups(
    groups: readonly CounterpartyGroup[],
    sortBy: RelationshipSort,
): CounterpartyGroup[] {
    return groups.toSorted((a, b) => {
        const primary =
            sortBy === "name"
                ? a.meta.title.localeCompare(b.meta.title)
                : sortBy === "count"
                  ? b.history.length - a.history.length
                  : a.newestOrder - b.newestOrder;
        return primary || a.newestOrder - b.newestOrder || a.other.localeCompare(b.other);
    });
}

export type GraphNode = {
    id: string;
    meta: RelationshipMeta;
    degree: number;
    x: number;
    y: number;
    vx: number;
    vy: number;
};
export type GraphPair = { key: string; a: string; b: string; shifts: RelationshipShift[]; isMutual: boolean };
export type GraphEdge = {
    key: string;
    pairKey: string;
    source: GraphNode;
    target: GraphNode;
    shifts: RelationshipShift[];
    latest: RelationshipShift;
    isMutual: boolean;
    /** Largest direction pill of this pair, measured at the large font size. */
    pairLabelWidth?: number;
};
export type GraphView = { x: number; y: number; k: number };
export type RelationshipGraph = {
    nodes: GraphNode[];
    nodeMap: Map<string, GraphNode>;
    edges: GraphEdge[];
    pairs: GraphPair[];
    view: GraphView;
};
const pairKey = (a: string, b: string) => JSON.stringify([a, b].sort());
const edgeKey = (a: string, b: string) => JSON.stringify([a, b]);

export function buildRelationshipGraph(
    events: readonly RelationshipInput[],
    resolveMeta: ResolveRelationshipMeta,
    {
        onlyCharacters = false,
        mutualOnly = false,
        minShifts = 1,
    }: {
        onlyCharacters?: boolean;
        mutualOnly?: boolean;
        minShifts?: number;
    } = {},
): RelationshipGraph {
    const allPairs = new Map<string, GraphPair>();
    const directed = new Map<string, RelationshipShift[]>();
    for (const shift of flattenShifts(events)) {
        const key = pairKey(shift.from, shift.to);
        let pair = allPairs.get(key);
        if (!pair) {
            const [a, b] = [shift.from, shift.to].sort();
            pair = { key, a, b, shifts: [], isMutual: false };
            allPairs.set(key, pair);
        }
        pair.shifts.push(shift);
        const direction = edgeKey(shift.from, shift.to);
        const history = directed.get(direction) ?? [];
        history.push(shift);
        directed.set(direction, history);
    }
    const pairs = [...allPairs.values()]
        .filter((pair) => {
            pair.isMutual =
                pair.a !== pair.b && directed.has(edgeKey(pair.a, pair.b)) && directed.has(edgeKey(pair.b, pair.a));
            return (
                (!mutualOnly || pair.isMutual) &&
                pair.shifts.length >= Math.max(1, minShifts) &&
                (!onlyCharacters || [pair.a, pair.b].every((id) => resolveMeta(id)?.type === "character"))
            );
        })
        .sort((a, b) => a.key.localeCompare(b.key));
    const ids = [...new Set(pairs.flatMap(({ a, b }) => [a, b]))].sort();
    const degrees = new Map<string, number>();
    for (const pair of pairs) for (const id of new Set([pair.a, pair.b])) degrees.set(id, (degrees.get(id) ?? 0) + 1);
    const nodes = ids.map((id, index): GraphNode => {
        const angle = (index / Math.max(1, ids.length)) * Math.PI * 2;
        const radius = 120 + (index % 3) * 35;
        return {
            id,
            meta: relationshipMeta(id, resolveMeta),
            degree: degrees.get(id) ?? 0,
            x: Math.cos(angle) * radius,
            y: Math.sin(angle) * radius,
            vx: 0,
            vy: 0,
        };
    });
    const nodeMap = new Map(nodes.map((node) => [node.id, node]));
    const edges = pairs.flatMap((pair) => {
        const directions =
            pair.a === pair.b
                ? [[pair.a, pair.b]]
                : [
                      [pair.a, pair.b],
                      [pair.b, pair.a],
                  ];
        const pairLabelWidth = Math.max(
            ...directions.map(([from, to]) => {
                const label = directed.get(edgeKey(from, to))?.[0].direction;
                return label ? estimateLabelWidth(label, 13.5) + 16 : 160;
            }),
        );
        return directions.flatMap(([from, to]): GraphEdge[] => {
            const key = edgeKey(from, to);
            const shifts = directed.get(key);
            return shifts
                ? [
                      {
                          key,
                          pairKey: pair.key,
                          source: nodeMap.get(from)!,
                          target: nodeMap.get(to)!,
                          shifts,
                          latest: shifts[0],
                          isMutual: pair.isMutual,
                          pairLabelWidth,
                      },
                  ]
                : [];
        });
    });
    // Fixed initial positions, pair ordering and tick count make layout reproducible without randomness.
    const k = Math.sqrt((640 * 440) / Math.max(1, nodes.length)) * 1.05;
    for (let tick = 0; tick < 180; tick++) {
        const temperature = 28 * (1 - tick / 180);
        for (let i = 0; i < nodes.length; i++)
            for (let j = i + 1; j < nodes.length; j++) {
                const a = nodes[i],
                    b = nodes[j];
                const dx = a.x - b.x,
                    dy = a.y - b.y;
                const distance = Math.max(0.01, Math.hypot(dx, dy));
                const force = (k * k) / (distance * distance);
                a.vx += dx * force;
                a.vy += dy * force;
                b.vx -= dx * force;
                b.vy -= dy * force;
            }
        for (const pair of pairs) {
            if (pair.a === pair.b) continue;
            const a = nodeMap.get(pair.a)!,
                b = nodeMap.get(pair.b)!;
            const dx = b.x - a.x,
                dy = b.y - a.y;
            const distance = Math.max(0.01, Math.hypot(dx, dy));
            const force = ((distance - 115) * 0.12) / distance;
            a.vx += dx * force;
            a.vy += dy * force;
            b.vx -= dx * force;
            b.vy -= dy * force;
        }
        for (const node of nodes) {
            node.vx -= node.x * 0.04;
            node.vy -= node.y * 0.04;
            const magnitude = Math.hypot(node.vx, node.vy) || 1;
            const step = Math.min(magnitude, temperature) / magnitude;
            node.x += node.vx * step;
            node.y += node.vy * step;
            node.vx *= 0.25;
            node.vy *= 0.25;
        }
    }
    return { nodes, nodeMap, edges, pairs, view: { x: 0, y: 0, k: 1 } };
}

export function fitGraphView(sim: Pick<RelationshipGraph, "nodes">, width: number, height: number): GraphView {
    if (!sim.nodes.length) return { x: 0, y: 0, k: 1 };
    const w = Number.isFinite(width) && width > 0 ? width : 960;
    const h = Number.isFinite(height) && height > 0 ? height : 540;
    let minX = Infinity,
        maxX = -Infinity,
        minY = Infinity,
        maxY = -Infinity;
    for (const node of sim.nodes) {
        minX = Math.min(minX, node.x);
        maxX = Math.max(maxX, node.x);
        minY = Math.min(minY, node.y);
        maxY = Math.max(maxY, node.y);
    }
    return {
        x: -(minX + maxX) / 2,
        y: -(minY + maxY) / 2,
        k: Math.max(
            0.02,
            Math.min(
                1.6,
                Math.max(80, w - 180) / Math.max(80, maxX - minX),
                Math.max(80, h - 120) / Math.max(80, maxY - minY),
            ),
        ),
    };
}

export function estimateLabelWidth(text: string, fontSize: number): number {
    let units = 0;
    for (const char of text) units += char === " " ? 0.35 : (char.codePointAt(0) ?? 0) > 0x2e00 ? 1.02 : 0.62;
    return Math.max(24, Math.ceil(units * fontSize));
}

export type ScreenPoint = { sx: number; sy: number };
/** Paths and label anchors are already in pixels: zoom never scales fonts, pills or node radii. */
export function computeScreenEdgePath(
    edge: GraphEdge,
    pSrc: ScreenPoint,
    pTgt: ScreenPoint,
): { d: string; lx: number; ly: number } {
    const { sx, sy } = pSrc;
    const { sx: tx, sy: ty } = pTgt;
    if (edge.source.id === edge.target.id) {
        return {
            d: `M ${sx - 8} ${sy - 10} C ${sx - 65} ${sy - 85}, ${sx + 65} ${sy - 85}, ${sx + 8} ${sy - 14}`,
            lx: sx,
            ly: sy - 64,
        };
    }
    const dx = tx - sx,
        dy = ty - sy;
    const distance = Math.hypot(dx, dy) || 1;
    // Reversing source and target reverses this normal, separating mutual arcs and their labels.
    const labelWidth = edge.pairLabelWidth ?? estimateLabelWidth(edge.latest.direction, 13.5) + 16;
    // Clear the pill rectangles on at least one screen axis, including near-vertical edges.
    const clearX = (labelWidth + 12) / Math.max(0.001, Math.abs(dy / distance));
    const clearY = (13.5 + 10 + 12) / Math.max(0.001, Math.abs(dx / distance));
    const offset = edge.isMutual ? Math.max(32, Math.min(64, distance * 0.18), Math.min(clearX, clearY)) : 0;
    const mx = (sx + tx) / 2 - (dy / distance) * offset;
    const my = (sy + ty) / 2 + (dx / distance) * offset;
    const sourceDistance = Math.hypot(mx - sx, my - sy) || 1;
    const targetDistance = Math.hypot(tx - mx, ty - my) || 1;
    const rSource = 10 + Math.min(7, edge.source.degree * 0.9);
    const rTarget = 16 + Math.min(7, edge.target.degree * 0.9);
    const bx = sx + ((mx - sx) / sourceDistance) * rSource;
    const by = sy + ((my - sy) / sourceDistance) * rSource;
    const ex = tx - ((tx - mx) / targetDistance) * rTarget;
    const ey = ty - ((ty - my) / targetDistance) * rTarget;
    return { d: `M ${bx} ${by} Q ${mx} ${my} ${ex} ${ey}`, lx: (bx + 2 * mx + ex) / 4, ly: (by + 2 * my + ey) / 4 };
}
