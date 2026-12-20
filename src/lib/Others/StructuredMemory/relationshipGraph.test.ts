// @vitest-environment happy-dom
import { flushSync, mount, unmount } from "svelte";
import { fromStore, writable } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { language } from "src/lang";
import { changeSelect } from "src/lib/UI/tests/changeSelect";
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
import MemoryRelationshipGraph from "./MemoryRelationshipGraph.svelte";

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

/** The same connections between pages as `sampleEvents`, told by newer labels. */
const relabelledEvents = sampleEvents.map((event) => ({
    ...event,
    title: `${event.title} (revised)`,
    shifts: event.shifts.map((shift) => ({ ...shift, direction: `${shift.direction}, revised` })),
}));

afterEach(() => void vi.restoreAllMocks());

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

    it("keeps exact positions without simulating for the same visible pairs and lays out changed pairs afresh", () => {
        const onScreen = buildRelationshipGraph(sampleEvents, resolveMeta);
        Object.assign(onScreen.nodeMap.get("kael")!, { x: 412.5, y: -87.25 });
        const positions = (graph: typeof onScreen) => graph.nodes.map(({ id, x, y }) => [id, x, y]);
        const arranged = positions(onScreen);
        const hypot = vi.spyOn(Math, "hypot");

        const refreshed = buildRelationshipGraph(relabelledEvents, resolveMeta, { previous: onScreen });
        // Every pair already has a shift, so this minimum hides none of them.
        const filtered = buildRelationshipGraph(sampleEvents, resolveMeta, { minShifts: 1, previous: onScreen });
        expect(hypot).toHaveBeenCalledTimes(0);
        for (const graph of [refreshed, filtered]) {
            expect(positions(graph)).toEqual(arranged);
            expect(graph.layoutKept).toBe(true);
        }
        expect(refreshed.edges.find(({ key }) => key === '["alice","kael"]')?.latest?.direction).toBe("wary, revised");

        // As many pairs and the same pages as before, but Mina now connects to the guild instead of Alice.
        const rewired = sampleEvents.map((event) => ({
            ...event,
            shifts: event.shifts.map((shift) => (shift.from === "mina" ? { ...shift, to: "guild" } : shift)),
        }));
        const changed = buildRelationshipGraph(rewired, resolveMeta, { previous: onScreen });
        expect(changed.pairs).toHaveLength(onScreen.pairs.length);
        expect(changed.layoutKept).toBe(false);
        expect(positions(changed)).toEqual(positions(buildRelationshipGraph(rewired, resolveMeta)));
        expect(positions(changed)).not.toEqual(arranged);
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

describe("MemoryRelationshipGraph", () => {
    const text = language.structuredMemory.relationships;
    // Without Alice's shift toward herself, every counterparty is another page.
    const betweenPages = sampleEvents.map((event) => ({
        ...event,
        shifts: event.shifts.filter(({ from, to }) => from !== to),
    }));
    let target: HTMLDivElement;
    let instance: ReturnType<typeof mount> | undefined;

    beforeEach(() => {
        target = document.createElement("div");
        document.body.append(target);
    });
    afterEach(async () => {
        if (instance) await unmount(instance);
        instance = undefined;
        target.remove();
    });

    /** Mounts the graph and returns a function that hands it new events, as a data refresh does. */
    function show(initial: StructuredMemoryRelationshipEvent[]) {
        const events = writable(initial);
        const current = fromStore(events);
        instance = mount(MemoryRelationshipGraph, {
            target,
            props: {
                get events() {
                    return current.current;
                },
                resolveMeta,
                open: () => {},
            },
        });
        flushSync();
        return (next: StructuredMemoryRelationshipEvent[]) => {
            events.set(next);
            flushSync();
        };
    }
    function element<T extends Element>(selector: string) {
        const found = target.querySelector<T>(selector);
        expect(found, selector).not.toBeNull();
        return found!;
    }
    const nodeAttributes = (name: string) =>
        Object.fromEntries(
            [...target.querySelectorAll("[data-relationship-node]")].map((node) => [
                node.getAttribute("data-relationship-node"),
                node.getAttribute(name),
            ]),
        );
    const positions = () => nodeAttributes("transform");
    function pointer(on: Element, type: string, clientX = 0, clientY = 0) {
        on.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, button: 0, clientX, clientY }));
        flushSync();
    }
    function drag(on: Element, dx: number, dy: number) {
        pointer(on, "pointerdown", 100, 100);
        pointer(on, "pointermove", 100 + dx, 100 + dy);
        pointer(on, "pointerup", 100 + dx, 100 + dy);
    }
    function pressButton(label: string) {
        const button = [...target.querySelectorAll("button")].find(
            (button) => button.textContent?.trim() === label || button.getAttribute("aria-label") === label,
        );
        expect(button, label).toBeDefined();
        button!.click();
        flushSync();
    }
    function toggleOnlyCharacters() {
        element<HTMLInputElement>('[data-memory-relationships-filters] input[type="checkbox"]').click();
        flushSync();
    }
    function chooseMinShifts(count: number) {
        const select = element<HTMLSelectElement>(`select[aria-label="${text.minShiftsLabel}"]`);
        changeSelect(select, String(count));
        flushSync();
    }
    function arrange() {
        pressButton(text.zoomIn);
        drag(element("[data-memory-relationships-graph]"), -35, 20);
        drag(element('[data-relationship-node="kael"]'), 60, 45);
    }

    it("leaves dragged nodes, pan and zoom alone while the visible pairs stay, and lays out and fits otherwise", () => {
        const refresh = show(sampleEvents);
        const fitted = positions();
        arrange();
        const arranged = positions();
        expect(Object.keys(arranged)).toEqual(["alice", "guild", "kael", "mina"]);
        for (const id of Object.keys(arranged)) expect(arranged[id]).not.toBe(fitted[id]);

        const hypot = vi.spyOn(Math, "hypot");
        refresh(relabelledEvents);
        expect(element('[data-relationship-edge=\'["alice","kael"]\']').getAttribute("aria-label")).toContain(
            "wary, revised",
        );
        expect(positions()).toEqual(arranged);
        chooseMinShifts(1);
        expect(positions()).toEqual(arranged);
        // Drawing the edges measures a few distances; the simulation measures thousands over its 180 ticks.
        expect(hypot.mock.calls.length).toBeLessThan(180);
        hypot.mockRestore();

        toggleOnlyCharacters();
        expect(Object.keys(positions())).toEqual(["alice", "kael", "mina"]);
        toggleOnlyCharacters();
        expect(positions()).toEqual(fitted);

        arrange();
        expect(positions()).toEqual(arranged);
        pressButton(text.rearrange);
        expect(positions()).toEqual(fitted);
    });

    it("highlights a hovered edge's two ends and lists a page's visible counterparties newest first", () => {
        const refresh = show(betweenPages.toReversed());
        const edge = element('[data-relationship-edge=\'["kael","alice"]\']');
        pointer(edge, "pointerenter");
        expect(nodeAttributes("opacity")).toEqual({ alice: "1", kael: "1", guild: "0.15", mina: "0.15" });
        pointer(edge, "pointerleave");
        expect(nodeAttributes("opacity")).toEqual({ alice: "1", kael: "1", guild: "1", mina: "1" });

        const select = (id: string) => {
            const node = element(`[data-relationship-node="${id}"]`);
            pointer(node, "pointerdown");
            pointer(node, "pointerup");
        };
        const counterparties = () =>
            [...target.querySelectorAll("[data-memory-relationship-node-shifts] button")].map((button) =>
                button.textContent?.replace(/\s+/g, " ").trim(),
            );
        const { shiftCount } = text;
        select("guild");
        expect(counterparties()).toEqual([`Alice · ${shiftCount(1)} ←`]);
        select("alice");
        expect(counterparties()).toEqual([
            `Kael · ${shiftCount(3)} ↔`,
            `Dawn Guild · ${shiftCount(1)} →`,
            `Mina · ${shiftCount(1)} ←`,
        ]);
        toggleOnlyCharacters();
        expect(counterparties()).toEqual([`Kael · ${shiftCount(3)} ↔`, `Mina · ${shiftCount(1)} ←`]);

        refresh([
            ...betweenPages,
            {
                id: "e4",
                title: "Farewell",
                sourceIndex: 20,
                storyTime: "Day 4",
                grade: 3,
                shifts: [{ from: "mina", to: "alice", direction: "grateful", note: "Waved from the pier" }],
            },
        ]);
        expect(counterparties()).toEqual([`Mina · ${shiftCount(2)} ←`, `Kael · ${shiftCount(3)} ↔`]);
    });
});
