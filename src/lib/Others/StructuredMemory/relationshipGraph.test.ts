// @vitest-environment node
import { describe, expect, it } from "vitest";
import type {
    StructuredMemoryRelationshipEvent,
    StructuredMemoryRelationshipStanding,
} from "../../../../shared/structuredMemory.ts";
import {
    buildRelationshipGraph,
    computeScreenEdgePath,
    estimateLabelWidth,
    filterCounterpartyGroups,
    fitGraphView,
    groupPageShifts,
    sortCounterpartyGroups,
    standingsForPage,
    type RelationshipMeta,
} from "./relationshipGraph";

const meta: Record<string, RelationshipMeta> = {
    alice: { title: "Alice", type: "character" },
    kael: { title: "Kael", type: "character" },
    mina: { title: "Mina", type: "character" },
    guild: { title: "Dawn Guild", type: "faction" },
};
const resolveMeta = (id: string) => meta[id];

const sampleEvents: StructuredMemoryRelationshipEvent[] = [
    {
        id: "e3",
        title: "Harbor standoff",
        sourceIndex: 10,
        storyTime: "Day 3",
        grade: 4,
        shifts: [
            { from: "alice", to: "kael", direction: "wary", note: "Still guarded" },
            { from: "kael", to: "alice", direction: "alliance", note: "Temporary truce" },
        ],
    },
    {
        id: "e2",
        title: "Dock ambush",
        sourceIndex: 5,
        storyTime: "Day 2",
        grade: 3,
        shifts: [
            { from: "alice", to: "kael", direction: "trust", note: "Saved her" },
            { from: "alice", to: "guild", direction: "distrust", note: "Bad deal" },
        ],
    },
    {
        id: "e1",
        title: "First meeting",
        sourceIndex: 1,
        storyTime: "Day 1",
        grade: 2,
        shifts: [
            { from: "mina", to: "alice", direction: "fond", note: "Helpful guide" },
            { from: "alice", to: "alice", direction: "resolve", note: "Self reflection" },
        ],
    },
];

describe("relationshipGraph", () => {
    it("groups shifts by counterparty, marks mutual only for distinct partners, and filters/sorts cleanly", () => {
        const groups = groupPageShifts("alice", sampleEvents, resolveMeta);
        expect(groups.map((g) => g.other)).toEqual(["kael", "guild", "mina", "alice"]);

        const kael = groups[0];
        expect(kael.mutual).toBe(true);
        expect(kael.latestOut?.direction).toBe("wary");
        expect(kael.latestIn?.direction).toBe("alliance");
        expect(kael.history.map((h) => h.eventId)).toEqual(["e3", "e3", "e2"]);

        const guild = groups[1];
        expect(guild.mutual).toBe(false);
        expect(guild.latestOut?.direction).toBe("distrust");
        expect(guild.latestIn).toBeNull();

        const missingSelf = groupPageShifts("alice", sampleEvents.slice(2), resolveMeta).find(
            (g) => g.other === "alice",
        );
        expect(missingSelf?.mutual).toBe(false);

        expect(filterCounterpartyGroups(groups, { direction: "mutual" }).map((g) => g.other)).toEqual(["kael"]);
        expect(filterCounterpartyGroups(groups, { direction: "in" }).map((g) => g.other)).toEqual([
            "kael",
            "mina",
            "alice",
        ]);
        expect(
            filterCounterpartyGroups(groups, { direction: "out", onlyCharacters: true }).map((g) => g.other),
        ).toEqual(["kael", "alice"]);
        expect(filterCounterpartyGroups(groups, { query: "gui" }).map((g) => g.other)).toEqual(["guild"]);

        expect(sortCounterpartyGroups(groups, "count").map((g) => g.other)).toEqual(["kael", "guild", "alice", "mina"]);
        expect(sortCounterpartyGroups(groups, "name").map((g) => g.other)).toEqual(["alice", "guild", "kael", "mina"]);
    });

    it("builds a deterministic force graph, applies filters, fits view, and separates mutual edge arcs", () => {
        const full = buildRelationshipGraph(sampleEvents, resolveMeta);
        const fullAgain = buildRelationshipGraph(sampleEvents, resolveMeta);
        expect(full.nodes.map((n) => [n.id, n.x, n.y])).toEqual(fullAgain.nodes.map((n) => [n.id, n.x, n.y]));
        expect(full.nodes.map((n) => n.id)).toEqual(["alice", "guild", "kael", "mina"]);

        const mutualOnly = buildRelationshipGraph(sampleEvents, resolveMeta, { mutualOnly: true });
        expect(mutualOnly.pairs.map((p) => p.key)).toEqual(['["alice","kael"]']);

        const minTwo = buildRelationshipGraph(sampleEvents, resolveMeta, { minShifts: 2 });
        expect(minTwo.pairs.map((p) => p.key)).toEqual(['["alice","kael"]']);

        const charsOnly = buildRelationshipGraph(sampleEvents, resolveMeta, { onlyCharacters: true });
        expect(charsOnly.nodeMap.has("guild")).toBe(false);

        const view = fitGraphView(full, 960, 540);
        expect(view.k).toBeGreaterThan(0);
        expect(view.k).toBeLessThanOrEqual(1.6);
        expect(fitGraphView({ nodes: [] }, 960, 540)).toEqual({ x: 0, y: 0, k: 1 });

        const [ab, ba] = mutualOnly.edges;
        const pA = { sx: 100, sy: 200 };
        const pB = { sx: 360, sy: 200 };
        const pathAB = computeScreenEdgePath(ab, pA, pB);
        const pathBA = computeScreenEdgePath(ba, pB, pA);
        expect(pathAB.ly).not.toBe(pathBA.ly);
        expect(Math.abs(pathAB.ly - pathBA.ly)).toBeGreaterThan(40);

        expect(estimateLabelWidth("신뢰 상승", 13.5)).toBeGreaterThan(estimateLabelWidth("ally", 13.5));
    });

    it("includes 0-shift page standings as standingOnly edges without counting them as shifts and keeps name entries unlinked", () => {
        const standings: StructuredMemoryRelationshipStanding[] = [
            {
                from: "alice",
                id: "rel-bob",
                target: { kind: "page", pageId: "bob", fallbackName: "Bob" },
                standing: "Childhood confidant",
                updatedAt: 10,
            },
            {
                from: "bob",
                id: "rel-alice",
                target: { kind: "page", pageId: "alice", fallbackName: "Alice" },
                standing: "Quietly protective",
                updatedAt: 11,
            },
            {
                from: "alice",
                id: "rel-npc",
                target: { kind: "name", name: "Innkeeper" },
                standing: "Pays rent on time",
                updatedAt: 12,
            },
        ];

        const graph = buildRelationshipGraph([], resolveMeta, { standings });
        expect(graph.nodes.map((n) => n.id)).toEqual(["alice", "bob"]);
        expect(graph.nodeMap.get("bob")?.meta.title).toBe("Bob");
        expect(graph.pairs).toHaveLength(1);
        expect(graph.pairs[0].shifts).toEqual([]);
        expect(graph.pairs[0].isMutual).toBe(true);
        expect(graph.edges.every((edge) => edge.standingOnly && edge.latest === null)).toBe(true);

        const [e1] = graph.edges;
        const path = computeScreenEdgePath(e1, { sx: 100, sy: 100 }, { sx: 300, sy: 100 });
        expect(path.d).toContain("M ");

        // Filtering by minShifts >= 1 hides standing-only edges (no shift count inflation).
        const shiftedOnly = buildRelationshipGraph([], resolveMeta, { standings, minShifts: 1 });
        expect(shiftedOnly.nodes).toEqual([]);
        expect(shiftedOnly.edges).toEqual([]);

        const forAlice = standingsForPage("alice", standings);
        expect(forAlice.linkedOut.map((s) => s.id)).toEqual(["rel-bob"]);
        expect(forAlice.linkedIn.map((s) => s.id)).toEqual(["rel-alice"]);
        expect(forAlice.unlinked.map((s) => s.id)).toEqual(["rel-npc"]);
    });
});
