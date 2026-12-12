<script lang="ts">
    import { untrack } from "svelte";
    import { language } from "src/lang";
    import type { MemoryPanelTarget } from "src/ts/process/structuredMemory.svelte";
    import type {
        StructuredMemoryRelationshipEvent,
        StructuredMemoryRelationshipStanding,
    } from "../../../../shared/structuredMemory.ts";
    import {
        buildRelationshipGraph,
        computeScreenEdgePath,
        estimateLabelWidth,
        fitGraphView,
        groupPageShifts,
        standingsForPage,
        standingPreview,
        type GraphEdge,
        type GraphNode,
        type GraphView,
        type RelationshipGraph,
        type ResolveRelationshipMeta,
    } from "./relationshipGraph";
    import MemoryRelationshipHistory from "./MemoryRelationshipHistory.svelte";

    let {
        events,
        standings = [],
        resolveMeta,
        focusId,
        open,
    }: {
        events: readonly StructuredMemoryRelationshipEvent[];
        standings?: readonly StructuredMemoryRelationshipStanding[];
        resolveMeta: ResolveRelationshipMeta;
        focusId?: string;
        open: (target: MemoryPanelTarget) => void;
    } = $props();
    const text = language.structuredMemory.relationships;
    const uid = $props.id();
    const standingFlagKeys = ["disputed", "userCorrected", "unsupported"] as const;
    const control = "rounded-md border border-darkborderc bg-darkbg px-2 py-1 text-xs";
    let onlyCharacters = $state(false);
    let mutualOnly = $state(false);
    let minShifts = $state(0);
    let allLabels = $state(false);
    let largeFont = $state(false);
    let query = $state("");
    let graph = $state.raw<RelationshipGraph>({
        nodes: [],
        nodeMap: new Map(),
        edges: [],
        pairs: [],
        view: { x: 0, y: 0, k: 1 },
    });
    let view = $state<GraphView>({ x: 0, y: 0, k: 1 });
    let geometry = $state(0);
    let selectedNode = $state<string | null>(null);
    let selectedPair = $state<string | null>(null);
    let hoveredNode = $state<string | null>(null);
    let hoveredPair = $state<string | null>(null);
    let svg = $state<SVGSVGElement>();
    let stage = $state<HTMLDivElement>();
    let width = $state(960);
    let height = $state(540);
    const nodeFontSize = $derived(largeFont ? 15 : 13);
    const edgeFontSize = $derived(largeFont ? 13.5 : 12);
    const search = $derived(query.trim().toLocaleLowerCase());
    const activeNode = $derived(hoveredNode ?? (selectedNode && graph.nodeMap.has(selectedNode) ? selectedNode : null));
    const activePair = $derived(hoveredPair ?? selectedPair);
    const neighbors = $derived(
        new Set(
            activeNode
                ? [
                      activeNode,
                      ...graph.pairs.flatMap((pair) =>
                          pair.a === activeNode ? [pair.b] : pair.b === activeNode ? [pair.a] : [],
                      ),
                  ]
                : [],
        ),
    );
    const pair = $derived(graph.pairs.find(({ key }) => key === selectedPair));
    const selected = $derived(selectedNode ? graph.nodeMap.get(selectedNode) : undefined);
    const counterparties = $derived(
        selectedNode
            ? groupPageShifts(selectedNode, events, resolveMeta).filter((group) =>
                  graph.pairs.some(
                      (pair) =>
                          (pair.a === selectedNode && pair.b === group.other) ||
                          (pair.b === selectedNode && pair.a === group.other),
                  ),
              )
            : [],
    );
    const projected = $derived.by(() => {
        geometry;
        return new Map(
            graph.nodes.map((node) => [
                node.id,
                {
                    sx: width / 2 + (node.x + view.x) * view.k,
                    sy: height / 2 + (node.y + view.y) * view.k,
                },
            ]),
        );
    });
    const edgePaths = $derived(
        graph.edges.map((edge) => ({
            edge,
            path: computeScreenEdgePath(edge, projected.get(edge.source.id)!, projected.get(edge.target.id)!),
        })),
    );

    const selectedStandings = $derived(standingsForPage(selectedNode ?? "", standings));
    const fallbackTitles = $derived(
        new Map(
            standings.flatMap((s) =>
                s.target.kind === "page" && s.target.fallbackName !== undefined
                    ? [[s.target.pageId, s.target.fallbackName] as const]
                    : [],
            ),
        ),
    );
    const pageLabel = (id: string) => resolveMeta(id)?.title ?? fallbackTitles.get(id) ?? id;
    const targetLabel = (standing: StructuredMemoryRelationshipStanding) =>
        standing.target.kind === "page" ? pageLabel(standing.target.pageId) : standing.target.name;
    const pairFor = (from: string, to: string) =>
        graph.pairs.find((p) => (p.a === from && p.b === to) || (p.a === to && p.b === from));
    const edgeLabel = (edge: GraphEdge) =>
        edge.latest
            ? edge.latest.direction || text.noDirection
            : standingPreview(edge.standing?.standing ?? "") || text.currentStandingBadge;

    function fit() {
        view = fitGraphView(graph, width, height);
    }
    function rebuild(rearrange = false) {
        const next = buildRelationshipGraph(events, resolveMeta, { onlyCharacters, mutualOnly, minShifts, standings });
        untrack(() => {
            // New labels and history can arrive without changing the connections a person arranged.
            const keepLayout =
                !rearrange &&
                next.pairs.length === graph.pairs.length &&
                next.pairs.every(({ key }, index) => key === graph.pairs[index].key);
            if (keepLayout) {
                for (const node of next.nodes) {
                    const prior = graph.nodeMap.get(node.id)!;
                    node.x = prior.x;
                    node.y = prior.y;
                }
            }
            graph = next;
            if (selectedPair && !next.pairs.some(({ key }) => key === selectedPair)) selectedPair = null;
            hoveredNode = null;
            hoveredPair = null;
            if (!keepLayout) fit();
        });
    }
    $effect(() => rebuild());
    $effect(() => {
        selectedNode = focusId ?? null;
        selectedPair = null;
    });
    $effect(() => {
        const element = stage;
        if (!element) return;
        const measure = () => {
            const rect = svg?.getBoundingClientRect() ?? element.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) return;
            width = rect.width;
            height = rect.height;
            fit();
        };
        untrack(measure);
        const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
        observer?.observe(element);
        return () => observer?.disconnect();
    });
    // Attach a non-passive listener so zoom does not also scroll the modal.
    $effect(() => {
        const element = svg;
        if (!element) return;
        const wheel = (event: WheelEvent) => {
            event.preventDefault();
            const rect = element.getBoundingClientRect();
            zoom(
                Math.exp(-Math.max(-100, Math.min(100, event.deltaY)) * 0.008),
                event.clientX - rect.left,
                event.clientY - rect.top,
            );
        };
        element.addEventListener("wheel", wheel, { passive: false });
        return () => element.removeEventListener("wheel", wheel);
    });

    function zoom(factor: number, x = width / 2, y = height / 2) {
        const k = Math.min(4, Math.max(0.02, view.k * factor));
        view = {
            x: view.x + (x - width / 2) * (1 / k - 1 / view.k),
            y: view.y + (y - height / 2) * (1 / k - 1 / view.k),
            k,
        };
    }
    function chooseNode(id: string) {
        selectedNode = id;
        selectedPair = null;
    }
    function chooseEdge(edge: GraphEdge) {
        selectedPair = edge.pairKey;
        selectedNode = null;
    }
    function edgeActive(edge: GraphEdge) {
        return activePair
            ? edge.pairKey === activePair
            : !!activeNode && (edge.source.id === activeNode || edge.target.id === activeNode);
    }
    function nodeOpacity(node: GraphNode) {
        if (activePair) {
            const pair = graph.pairs.find(({ key }) => key === activePair);
            return pair?.a === node.id || pair?.b === node.id ? 1 : 0.15;
        }
        if (activeNode) return neighbors.has(node.id) ? 1 : 0.15;
        return !search || node.meta.title.toLocaleLowerCase().includes(search) ? 1 : 0.2;
    }
    const colors: Record<string, string> = {
        character: "#82aaff",
        location: "#5dd6b4",
        faction: "#c099ff",
        item: "#f2c66d",
        concept: "#ee93b5",
        scene: "#8ad0e8",
    };
    type Drag = {
        pointerId: number;
        nodeId: string | null;
        edgeKey: string | null;
        isBg: boolean;
        startX: number;
        startY: number;
        origX: number;
        origY: number;
        moved: boolean;
    };
    let drag: Drag | null = null;
    function pointerDown(event: PointerEvent) {
        if (event.button !== 0 || drag || !svg || !(event.target instanceof Element)) return;
        const nodeId = event.target.closest("[data-relationship-node]")?.getAttribute("data-relationship-node") ?? null;
        const edgeKey =
            event.target.closest("[data-relationship-edge]")?.getAttribute("data-relationship-edge") ?? null;
        const node = nodeId ? graph.nodeMap.get(nodeId) : undefined;
        // Capture the original target: pointer capture retargets pointerup to the SVG itself.
        drag = {
            pointerId: event.pointerId,
            nodeId,
            edgeKey,
            isBg: !nodeId && !edgeKey,
            startX: event.clientX,
            startY: event.clientY,
            origX: node?.x ?? view.x,
            origY: node?.y ?? view.y,
            moved: false,
        };
        svg.setPointerCapture?.(event.pointerId);
    }
    function pointerMove(event: PointerEvent) {
        if (!drag || event.pointerId !== drag.pointerId) return;
        const dx = event.clientX - drag.startX,
            dy = event.clientY - drag.startY;
        if (Math.hypot(dx, dy) > 4) drag.moved = true;
        if (!drag.moved) return;
        const node = drag.nodeId ? graph.nodeMap.get(drag.nodeId) : undefined;
        if (node) {
            node.x = drag.origX + dx / view.k;
            node.y = drag.origY + dy / view.k;
            geometry++;
        } else if (drag.isBg) view = { ...view, x: drag.origX + dx / view.k, y: drag.origY + dy / view.k };
    }
    function pointerUp(event: PointerEvent) {
        if (!drag || event.pointerId !== drag.pointerId) return;
        const pressed = drag;
        drag = null;
        if (svg?.hasPointerCapture?.(event.pointerId)) svg.releasePointerCapture(event.pointerId);
        if (pressed.moved) return;
        if (pressed.nodeId) chooseNode(pressed.nodeId);
        else if (pressed.edgeKey) {
            const edge = graph.edges.find(({ key }) => key === pressed.edgeKey);
            if (edge) chooseEdge(edge);
        } else if (pressed.isBg) {
            selectedNode = null;
            selectedPair = null;
        }
    }
    function cancelPointer() {
        drag = null;
    }
    function activate(event: KeyboardEvent, action: () => void) {
        if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            action();
        }
    }
</script>

<div class="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs" data-memory-relationships-filters>
    <label class="flex items-center gap-1"
        ><input type="checkbox" bind:checked={onlyCharacters} />{text.onlyCharacters}</label
    >
    <label class="flex items-center gap-1"><input type="checkbox" bind:checked={mutualOnly} />{text.mutualOnly}</label>
    <select class={control} aria-label={text.minShiftsLabel} bind:value={minShifts}>
        {#each [0, 1, 2, 3, 5, 10] as count}<option value={count}
                >{count === 0 ? text.allConnections : text.minShifts(count)}</option
            >{/each}
    </select>
    <label class="flex items-center gap-1"
        >{text.labels}
        <select class={control} aria-label={text.labels} bind:value={allLabels}
            ><option value={false}>{text.labelsFocus}</option><option value={true}>{text.labelsAlways}</option></select
        >
    </label>
    <label class="flex items-center gap-1"
        >{text.font}
        <select class={control} aria-label={text.font} bind:value={largeFont}
            ><option value={false}>{text.fontNormal}</option><option value={true}>{text.fontLarge}</option></select
        >
    </label>
    <input type="search" class={control} placeholder={text.search} aria-label={text.search} bind:value={query} />
</div>
<div class="flex flex-wrap items-center justify-between gap-2">
    <div class="flex flex-wrap items-center gap-3 text-xs text-textcolor2">
        <p role="status">{text.graphSummary(graph.nodes.length, graph.pairs.length)}</p>
        {#if graph.edges.some((edge) => edge.standingOnly)}
            <span class="flex items-center gap-1"
                ><span class="w-5 border-t border-[#8ba3c7]" aria-hidden="true"></span>{text.shiftEdgeLegend}</span
            >
            <span class="flex items-center gap-1"
                ><span class="w-5 border-t border-dashed border-[#6fb7a8]" aria-hidden="true"
                ></span>{text.standingEdgeLegend}</span
            >
        {/if}
    </div>
    <div class="flex flex-wrap gap-1">
        <button type="button" class={control} aria-label={text.zoomIn} onclick={() => zoom(1.25)}>+</button>
        <button type="button" class={control} aria-label={text.zoomOut} onclick={() => zoom(0.8)}>−</button>
        <button type="button" class={control} onclick={fit}>{text.fit}</button>
        <button type="button" class={control} onclick={() => rebuild(true)}>{text.rearrange}</button>
    </div>
</div>
<p id={`${uid}-help`} class="text-xs text-textcolor2">{text.graphHelp}</p>
<div
    bind:this={stage}
    class="relative h-[360px] min-w-0 overflow-hidden rounded-xl border border-darkborderc bg-darkbutton/20 sm:h-[520px]"
>
    <svg
        bind:this={svg}
        width="100%"
        height="100%"
        class="touch-none select-none"
        role="group"
        aria-label={language.structuredMemory.panel.relationships}
        aria-describedby={`${uid}-help`}
        onpointerdown={pointerDown}
        onpointermove={pointerMove}
        onpointerup={pointerUp}
        onpointercancel={cancelPointer}
        onlostpointercapture={cancelPointer}
        data-memory-relationships-graph
    >
        <defs>
            <marker
                id={`${uid}-arrow`}
                viewBox="0 0 10 10"
                refX="8"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto"
            >
                <path d="M 0 1.5 L 8 5 L 0 8.5 z" fill="#8ba3c7" />
            </marker>
            <marker
                id={`${uid}-standing-arrow`}
                viewBox="0 0 10 10"
                refX="8"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto"
            >
                <path d="M 0 1.5 L 8 5 L 0 8.5 z" fill="#6fb7a8" />
            </marker>
        </defs>
        <rect {width} {height} fill="transparent" />
        {#each edgePaths as { edge, path } (edge.key)}
            {@const active = edgeActive(edge)}
            <g
                data-relationship-edge={edge.key}
                data-relationship-edge-kind={edge.standingOnly ? "standing" : "shift"}
                role="button"
                tabindex="0"
                class="cursor-pointer outline-none"
                aria-label={`${edge.source.meta.title} → ${edge.target.meta.title}: ${edgeLabel(edge)}`}
                aria-pressed={selectedPair === edge.pairKey}
                onkeydown={(event) => activate(event, () => chooseEdge(edge))}
                onpointerenter={() => (hoveredPair = edge.pairKey)}
                onpointerleave={() => (hoveredPair = null)}
                onfocus={() => (hoveredPair = edge.pairKey)}
                onblur={() => (hoveredPair = null)}
            >
                <path
                    d={path.d}
                    fill="none"
                    stroke={active
                        ? edge.target.id === activeNode
                            ? "#fb923c"
                            : "#60a5fa"
                        : edge.standingOnly
                          ? "#6fb7a8"
                          : "#8ba3c7"}
                    stroke-width={active ? 2.5 : 1.4}
                    opacity={active ? 1 : activeNode || activePair ? 0.12 : 0.55}
                    stroke-dasharray={edge.standingOnly ? "5 4" : undefined}
                    marker-end={edge.standingOnly ? `url(#${uid}-standing-arrow)` : `url(#${uid}-arrow)`}
                />
                <path d={path.d} fill="none" stroke="transparent" stroke-width="14" />
            </g>
        {/each}
        {#each graph.nodes as node (node.id)}
            {@const pos = projected.get(node.id)!}
            {@const radius = 10 + Math.min(7, node.degree * 0.9)}
            {@const match = !!search && node.meta.title.toLocaleLowerCase().includes(search)}
            <g
                transform={`translate(${pos.sx}, ${pos.sy})`}
                opacity={nodeOpacity(node)}
                data-relationship-node={node.id}
                role="button"
                tabindex="0"
                aria-label={node.meta.title}
                aria-pressed={selectedNode === node.id}
                class="cursor-pointer outline-none"
                onkeydown={(event) => activate(event, () => chooseNode(node.id))}
                onpointerenter={() => (hoveredNode = node.id)}
                onpointerleave={() => (hoveredNode = null)}
                onfocus={() => (hoveredNode = node.id)}
                onblur={() => (hoveredNode = null)}
            >
                <title>{node.meta.title}</title>
                {#if selectedNode === node.id || hoveredNode === node.id || match}
                    <circle r={radius + 5} fill="none" stroke={match ? "#eabf56" : "#82aaff"} stroke-width="2" />
                {/if}
                <circle
                    r={radius}
                    fill={colors[node.meta.type] ?? "#9da5b4"}
                    stroke="var(--risu-theme-darkbg)"
                    stroke-width="2"
                />
                {#if allLabels || neighbors.has(node.id) || match || (activePair && nodeOpacity(node) === 1)}
                    <text
                        y={radius + nodeFontSize + 4}
                        text-anchor="middle"
                        font-size={nodeFontSize}
                        font-weight="600"
                        fill="var(--risu-theme-textcolor)"
                        stroke="var(--risu-theme-darkbg)"
                        stroke-width="4"
                        paint-order="stroke"
                        pointer-events="none">{node.meta.title}</text
                    >
                {/if}
            </g>
        {/each}
        {#each edgePaths as { edge, path } (edge.key)}
            {#if allLabels || edgeActive(edge)}
                {@const label = edgeLabel(edge)}
                {@const labelWidth = estimateLabelWidth(label, edgeFontSize) + 16}
                <g
                    transform={`translate(${path.lx}, ${path.ly})`}
                    pointer-events="none"
                    opacity={edgeActive(edge) || (!activeNode && !activePair) ? 1 : 0.2}
                    aria-hidden="true"
                >
                    <rect
                        x={-labelWidth / 2}
                        y={-(edgeFontSize + 10) / 2}
                        width={labelWidth}
                        height={edgeFontSize + 10}
                        rx={(edgeFontSize + 10) / 2}
                        fill="var(--risu-theme-darkbg)"
                        fill-opacity="0.95"
                        stroke="#8ba3c7"
                        stroke-opacity="0.6"
                    />
                    <text
                        y={edgeFontSize * 0.35}
                        text-anchor="middle"
                        font-size={edgeFontSize}
                        fill="var(--risu-theme-textcolor)">{label}</text
                    >
                </g>
            {/if}
        {/each}
    </svg>
    {#if !graph.nodes.length}<p
            class="pointer-events-none absolute inset-0 flex items-center justify-center p-6 text-center text-sm text-textcolor2"
        >
            {events.length || standings.length ? text.noMatches : text.empty}
        </p>{/if}
</div>
{#if selected}
    <aside
        class="min-w-0 space-y-3 rounded-lg border border-darkborderc p-3"
        data-memory-relationship-node-inspector={selected.id}
    >
        <div class="flex flex-wrap items-center justify-between gap-2">
            <h3 class="break-words font-semibold">{selected.meta.title}</h3>
            <button
                type="button"
                class={control}
                disabled={selected.meta.missing}
                onclick={() => open({ tab: "pages", id: selected.id })}>{text.openPage}</button
            >
        </div>
        {#if selectedStandings.linkedOut.length || selectedStandings.linkedIn.length}
            <section class="space-y-2" data-memory-relationship-node-standings>
                <h4 class="text-xs font-semibold text-textcolor2">{text.currentStanding}</h4>
                {#each [...selectedStandings.linkedOut, ...selectedStandings.linkedIn] as standing}
                    {@const outgoing = standing.from === selected.id}
                    {@const other =
                        outgoing && standing.target.kind === "page" ? standing.target.pageId : standing.from}
                    {@const standingPair = pairFor(selected.id, other)}
                    <div class="space-y-1 break-words rounded-md border border-darkborderc p-2">
                        {#if standingPair}
                            <button
                                type="button"
                                class="text-xs underline decoration-dotted underline-offset-4"
                                onclick={() => {
                                    selectedPair = standingPair.key;
                                    selectedNode = null;
                                }}
                            >
                                {outgoing ? "→" : "←"}
                                {pageLabel(other)}
                            </button>
                        {:else}
                            <p class="text-xs">{outgoing ? "→" : "←"} {pageLabel(other)}</p>
                        {/if}
                        <p class="whitespace-pre-wrap text-sm">{standing.standing}</p>
                        {@render standingFlags(standing)}
                    </div>
                {/each}
            </section>
        {/if}
        {#if selectedStandings.unlinked.length}
            <section class="space-y-2" data-memory-relationship-unlinked>
                <h4 class="text-xs font-semibold text-textcolor2">{text.unlinkedRelationships}</h4>
                {#each selectedStandings.unlinked as standing (standing.id)}
                    <div class="space-y-1 break-words rounded-md border border-darkborderc p-2">
                        <p class="text-xs">
                            {targetLabel(standing)}
                            <span class="rounded-sm bg-darkbutton px-1.5 text-textcolor2">{text.unlinkedBadge}</span>
                        </p>
                        <p class="whitespace-pre-wrap text-sm">{standing.standing}</p>
                        {@render standingFlags(standing)}
                    </div>
                {/each}
            </section>
        {/if}
        {#if counterparties.length}
            <section class="space-y-2" data-memory-relationship-node-shifts>
                <h4 class="text-xs font-semibold text-textcolor2">{text.relationshipShifts}</h4>
                <div class="flex flex-wrap gap-2">
                    {#each counterparties as group (group.other)}
                        <button
                            type="button"
                            class="rounded-full border border-darkborderc bg-darkbutton px-3 py-1 text-xs"
                            onclick={() => {
                                selectedPair = pairFor(selected.id, group.other)?.key ?? null;
                                selectedNode = null;
                            }}
                        >
                            {pageLabel(group.other)} · {text.shiftCount(group.history.length)}
                            {group.mutual ? "↔" : group.latestOut ? "→" : "←"}
                        </button>
                    {/each}
                </div>
            </section>
        {/if}
    </aside>
{:else if pair}
    {@const firstShift = pair.shifts[0]}
    {@const firstStanding = pair.standings[0]}
    {@const titleFrom = firstShift?.from ?? firstStanding?.from ?? pair.a}
    {@const titleTo = firstShift?.to ?? (firstStanding?.target.kind === "page" ? firstStanding.target.pageId : pair.b)}
    <aside class="min-w-0 space-y-3 rounded-lg border border-darkborderc p-3" data-memory-relationship-pair-inspector>
        <h3 class="break-words font-semibold">
            {pageLabel(pair.isMutual ? pair.a : titleFrom)}
            {pair.isMutual ? "↔" : "→"}
            {pageLabel(pair.isMutual ? pair.b : titleTo)}
        </h3>
        {#if pair.standings.length > 0}
            <section class="space-y-2" data-memory-relationship-pair-standings>
                <h4 class="text-xs font-semibold text-textcolor2">{text.currentStanding}</h4>
                {#each pair.standings as standing}
                    <div class="space-y-1 break-words rounded-md border border-darkborderc p-2">
                        <p class="text-xs">{pageLabel(standing.from)} → {targetLabel(standing)}</p>
                        <p class="whitespace-pre-wrap text-sm">{standing.standing}</p>
                        {@render standingFlags(standing)}
                    </div>
                {/each}
            </section>
        {/if}
        <section class="space-y-2" data-memory-relationship-pair-shifts>
            <h4 class="text-xs font-semibold text-textcolor2">{text.relationshipShifts}</h4>
            {#if pair.shifts.length > 0}
                <MemoryRelationshipHistory history={pair.shifts} {resolveMeta} {open} />
            {:else}
                <p class="text-xs text-textcolor2">{text.noShiftsForPair}</p>
            {/if}
        </section>
    </aside>
{:else}<p class="text-sm text-textcolor2">{text.selectHint}</p>{/if}

{#snippet standingFlags(standing: StructuredMemoryRelationshipStanding)}
    <div class="flex flex-wrap gap-1 text-xs text-textcolor2">
        {#if standing.locked}<span class="rounded-sm bg-darkbutton px-1.5"
                >{language.structuredMemory.pages.locked}</span
            >{/if}
        {#each standingFlagKeys as flag}
            {#if standing[flag]}<span class="rounded-sm bg-darkbutton px-1.5"
                    >{language.structuredMemory.pages.flags[flag]}</span
                >{/if}
        {/each}
        {#if standing.legacy}<span class="rounded-sm bg-darkbutton px-1.5">{text.legacyBadge}</span>{/if}
    </div>
{/snippet}
