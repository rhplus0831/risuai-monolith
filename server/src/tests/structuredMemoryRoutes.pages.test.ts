// @vitest-environment node
import { StatementSync } from "node:sqlite";
import { STRUCTURED_MEMORY_LIMITS } from "../../../shared/structuredMemory.ts";
import { expect, it, vi } from "vitest";
import type {
    MemoryEvent,
    MemoryPage,
    StructuredMemoryEdit,
    StructuredMemoryPageTool,
} from "../../../shared/structuredMemory.ts";
import { changeRelationship, changeSection, type PageChanges } from "../prompt/memory/structured/pages.ts";
import { createKindRegistry, DEFAULT_RESOURCE_KINDS } from "../data/kinds.ts";
import * as tokenCounters from "../prompt/tokens.ts";
import {
    characterId,
    chatId,
    base,
    bytes,
    missingChatBase,
    page,
    event,
    answer,
    server,
    memorySnapshot,
    storeAdoptionChat,
    run,
    stageRun,
    importPageFile,
    setupStructuredMemoryRoutes,
    bindChat,
} from "./structuredMemoryRoutesHarness.ts";

setupStructuredMemoryRoutes();

it("returns only the saved scene revision and budget without page content bytes", async () => {
    // Keep tokenization at its I/O boundary deterministic; the route still resolves the bound model
    // and counts each required page.
    const create = tokenCounters.createTokenCounter;
    const created = vi.spyOn(tokenCounters, "createTokenCounter").mockImplementationOnce((options) => ({
        ...create(options),
        count: async () => 7,
    }));
    const s = await server().finally(() => created.mockRestore());
    bindChat(s);
    const profiles = createKindRegistry(DEFAULT_RESOURCE_KINDS).get("modelProfiles")!;
    const current = s.store.get(profiles, "main")!;
    s.store.put(
        profiles,
        "main",
        (current.data as object[]).map((profile) => ({ ...profile, modelId: "reverse_proxy" })),
        current.revision,
    );
    const scene = { ...page("scene", "SCENE BODY MUST NOT TRAVEL"), type: "scene" as const };
    const required = { ...page("required", "OTHER PAGE BODY"), type: "note" as const, contextMode: "always" as const };
    const revision = s.write({ pages: [scene, required] });
    const route = `${base}/records/pages/scene`;
    // The existing opt-in full record read keeps its body and carries the same count.
    const full = await answer(await s.request(`${route}?sceneBudget=1`));
    expect(full).toMatchObject({ revision, data: scene, sceneBudget: expect.any(Object) });
    const response = await s.request(`${route}?sceneBudget=only`);
    const body = await response.clone().text();
    expect(body).not.toContain(scene.sections[0].body);
    expect(body).not.toContain(required.sections[0].body);
    expect(await answer(response)).toEqual({ revision, sceneBudget: full.sceneBudget });
});

it("returns a null budget without a record when counting is unavailable or the page is not a scene", async () => {
    const s = await server();
    // An unbound chat can read saved pages, but cannot choose a model to count them.
    const revision = s.write({ pages: [{ ...page("scene"), type: "scene" }, page("location")] });
    expect(await answer(await s.request(`${base}/records/pages/scene?sceneBudget=only`))).toEqual({
        revision,
        sceneBudget: null,
    });
    bindChat(s);
    expect(await answer(await s.request(`${base}/records/pages/location?sceneBudget=only`))).toEqual({
        revision,
        sceneBudget: null,
    });
});

it("restores a writer change's text, evidence and marks once and counts only later unretracted events", async () => {
    const s = await server();
    const earlier = {
        body: "The gate was closed.",
        provenance: ["old"],
        sources: [{ messageId: "old-message", hash: "old-hash", index: 0 }],
        userCorrected: true,
        disputed: true,
        unsupported: true,
        pinned: true,
        suppressed: true,
    };
    const p = page("p", "The gate is open.");
    p.sections[0] = {
        ...p.sections[0],
        provenance: ["opening"],
        sources: [],
        locked: true,
        pinned: true,
        suppressed: true,
    };
    p.history = [
        {
            id: "change",
            heading: "Facts",
            before: earlier,
            kind: "change",
            eventId: "opening",
            highlighted: true,
            at: 2,
        },
    ];
    const stale = s.write({
        pages: [p],
        events: [
            event("old"),
            event("opening"),
            { ...event("removed"), status: "retracted" },
            event("later"),
            { ...event("stale"), status: "stale" },
        ],
    });
    const reverted = await answer(
        await s.json(`${base}/revert`, { revision: stale, pageId: "p", historyId: "change" }),
    );
    expect(reverted).toMatchObject({
        reverted: true,
        laterEvents: 2,
        data: {
            sections: [{ ...earlier, heading: "Facts", locked: true, updatedAt: Date.now() }],
            history: [
                { ...p.history[0], revertedBy: "user" },
                {
                    id: expect.any(String),
                    heading: "Facts",
                    kind: "revert",
                    highlighted: false,
                    at: Date.now(),
                    before: {
                        body: "The gate is open.",
                        provenance: ["opening"],
                        sources: [],
                        pinned: true,
                        suppressed: true,
                    },
                },
            ],
        },
    });
    expect(reverted.data.history).toHaveLength(2);
    expect(await answer(await s.request(`${base}/records/pages/p`))).toEqual({
        revision: reverted.revision,
        data: reverted.data,
    });
    expect(
        await answer(await s.json(`${base}/revert`, { revision: reverted.revision, pageId: "p", historyId: "change" })),
    ).toEqual({ ...reverted, reverted: false, laterEvents: 0 });
    expect(
        await answer(await s.json(`${base}/revert`, { revision: stale, pageId: "p", historyId: "change" }), 409),
    ).toMatchObject({ revision: reverted.revision });
    expect(await answer(await s.request(`${base}/records/pages/p`))).toEqual({
        revision: reverted.revision,
        data: reverted.data,
    });

    const orphan = { ...p, id: "orphan", history: [{ ...p.history[0], eventId: "not-listed" }] };
    const revision = s.write({ pages: [orphan] });
    expect(
        await answer(await s.json(`${base}/revert`, { revision, pageId: "orphan", historyId: "change" })),
    ).toMatchObject({ reverted: true, laterEvents: 0 });
});

it("reverts compactions with their patch by either id and undoes repeated-event changes newest first", async () => {
    const s = await server();
    const snapshot = (body: string) => ({ body, provenance: [], sources: [] });
    for (const historyId of ["patch", "compact"]) {
        const p = page(historyId, "Shortened");
        p.history = [
            {
                id: "patch",
                heading: "Facts",
                before: snapshot("Original"),
                kind: "change",
                eventId: "same-event",
                highlighted: true,
                at: 1,
            },
            {
                id: "compact",
                heading: "Facts",
                before: snapshot("Long replacement"),
                kind: "compact",
                eventId: "same-event",
                highlighted: true,
                at: 1,
            },
        ];
        const revision = s.write({ pages: [p] });
        const result = await answer(await s.json(`${base}/revert`, { revision, pageId: p.id, historyId }));
        expect(result.data.sections[0].body).toBe("Original");
        expect(result.data.history).toEqual([
            ...p.history.map((entry) => ({ ...entry, revertedBy: "user" })),
            expect.objectContaining({ kind: "revert", before: snapshot("Shortened"), highlighted: false }),
        ]);
    }
    const p = page("scene", "Third scene");
    p.type = "scene";
    p.history = [
        {
            id: "first",
            heading: "Facts",
            before: snapshot("First scene"),
            kind: "change",
            eventId: "repeat",
            highlighted: true,
            at: 1,
        },
        {
            id: "second",
            heading: "Facts",
            before: snapshot("Second scene"),
            kind: "change",
            eventId: "repeat",
            highlighted: true,
            at: 1,
        },
    ];
    let revision = s.write({ pages: [p] });
    expect(
        await answer(await s.json(`${base}/revert`, { revision, pageId: p.id, historyId: "first" }), 409),
    ).toMatchObject({ reason: "superseded" });
    const latest = await answer(await s.json(`${base}/revert`, { revision, pageId: p.id, historyId: "second" }));
    expect(latest.data.sections[0].body).toBe("Second scene");
    expect(latest.data.history[0].revertedBy).toBeUndefined();
    const oldest = await answer(
        await s.json(`${base}/revert`, { revision: latest.revision, pageId: p.id, historyId: "first" }),
    );
    expect(oldest.data.sections[0].body).toBe("First scene");

    const edited = page("edited", "Writer text");
    edited.history = [{ ...p.history[0], id: "writer" }];
    revision = s.write({ pages: [edited] });
    const personal = await answer(
        await s.json(`${base}/edits`, {
            revision,
            edit: { kind: "section", pageId: edited.id, heading: "Facts", body: "My correction" },
        }),
    );
    expect(personal.data.history.at(-1)).toMatchObject({ kind: "edit", highlighted: false });
    expect(
        await answer(
            await s.json(`${base}/revert`, { revision: personal.revision, pageId: edited.id, historyId: "writer" }),
            409,
        ),
    ).toMatchObject({ reason: "superseded" });
    expect(await answer(await s.request(`${base}/records/pages/edited`))).toEqual({
        revision: personal.revision,
        data: personal.data,
    });

    const compact = page("trimmed", "Shortened");
    compact.history = [
        {
            id: "compact",
            heading: "Facts",
            before: snapshot("Long replacement"),
            kind: "compact",
            eventId: "old",
            highlighted: true,
            at: 1,
        },
    ];
    revision = s.write({ pages: [compact] });
    expect(
        await answer(await s.json(`${base}/revert`, { revision, pageId: compact.id, historyId: "compact" }), 409),
    ).toMatchObject({ reason: "superseded" });
});

it("refuses legacy relationship reverts after conversion and keeps the exported page restorable", async () => {
    const s = await server();
    const ada = page("ada", "- Ben: Acquaintance");
    ada.type = "character";
    ada.sections[0].heading = "relationships";
    const changes: PageChanges = new Map();
    changeSection(
        changes,
        ada,
        { heading: "relationships", body: "- Ben: Friend", kind: "change" },
        { eventId: "e", sources: [], at: 2, newId: () => "legacy" },
    );
    const pageId = ada.id;
    const revision = s.write({ pages: [changes.get(pageId)!.page] });
    const added = await answer(
        await s.json(`${base}/edits`, {
            revision,
            edit: { kind: "relationshipAdd", pageId, target: { kind: "name", name: "Guard" }, standing: "Ally" },
        }),
    );
    const checkRefusal = async (revision: string) => {
        const before = memorySnapshot(s, chatId);
        expect(
            await answer(await s.json(`${base}/revert`, { revision, pageId, historyId: "legacy" }), 409),
        ).toMatchObject({ reason: "superseded" });
        expect(memorySnapshot(s, chatId)).toEqual(before);
    };
    expect(added.data.relationships).toHaveLength(2);
    await checkRefusal(added.revision);
    let current = added;
    for (const { id } of added.data.relationships) {
        current = await answer(
            await s.json(`${base}/edits`, {
                revision: current.revision,
                edit: { kind: "relationshipDelete", pageId, relationshipId: id },
            }),
        );
    }
    expect(current.data.relationships).toEqual([]);
    await checkRefusal(current.revision);
    const { pages, events } = await answer(await s.request(`${base}/package`));
    const destination = await server();
    expect(await answer(await destination.json(`${base}/restore`, { pages, events, threads: [] }))).toMatchObject({
        restored: true,
    });
    expect(memorySnapshot(destination, chatId).records.pages).toEqual([current.data]);
});

it("refuses non-writer and lost history entries and fences reverts throughout a rebuild", async () => {
    const s = await server();
    const p = page("p");
    p.history = [
        { id: "create", heading: null, before: null, kind: "create", eventId: "e", highlighted: true, at: 1 },
        { id: "edit", heading: "Facts", before: null, kind: "edit", highlighted: false, at: 2 },
        { id: "revert", heading: "Facts", before: null, kind: "revert", highlighted: false, at: 3 },
        { id: "writer", heading: "Facts", before: null, kind: "create", eventId: "e", highlighted: true, at: 4 },
    ];
    const revision = s.write({ pages: [p] });
    for (const historyId of ["create", "edit", "revert"])
        await answer(await s.json(`${base}/revert`, { revision, pageId: "p", historyId }), 400);
    expect(
        await answer(await s.json(`${base}/revert`, { revision, pageId: "p", historyId: "evicted" }), 404),
    ).toMatchObject({ reason: "recordGone" });
    stageRun(s);
    for (const stopped of [false, true]) {
        if (stopped) s.store.memory.rebuild.noteStop(characterId, chatId, { epoch: s.epoch, reason: "cancelled" });
        expect(
            await answer(await s.json(`${base}/revert`, { revision, pageId: "p", historyId: "writer" }), 409),
        ).toMatchObject({ reason: "fenced" });
    }
    expect(await answer(await s.request(`${base}/records/pages/p`))).toEqual({ revision, data: p });
});

it("persists renamed titles and replacement aliases through page tools and record reads", async () => {
    const s = await server();
    const original = { ...page("p"), aliases: ["Quay"] };
    const revision = s.write({ pages: [original] });
    const renamed = await answer(
        await s.json(`${base}/page-tools`, {
            revision,
            tool: { kind: "rename", pageId: "p", title: "  Harbor  " },
        }),
    );
    const expectedRename = { ...original, title: "Harbor", aliases: ["Quay", "Place p"], namedByUser: true };
    expect(renamed).toEqual({ revision: expect.any(String), data: expectedRename });
    expect(renamed.revision).not.toBe(revision);
    expect(await answer(await s.request(`${base}/records/pages/p`))).toEqual({
        revision: renamed.revision,
        data: expectedRename,
    });
    expect((await answer(await s.request(base))).pages).toEqual([
        expect.objectContaining({ id: "p", title: "Harbor" }),
    ]);

    const aliased = await answer(
        await s.json(`${base}/page-tools`, {
            revision: renamed.revision,
            tool: { kind: "aliases", pageId: "p", aliases: [" Port ", "Landing"] },
        }),
    );
    const expectedAliases = { ...expectedRename, aliases: ["Port", "Landing"] };
    expect(aliased).toEqual({ revision: expect.any(String), data: expectedAliases });
    expect(aliased.revision).not.toBe(renamed.revision);
    expect(await answer(await s.request(`${base}/records/pages/p`))).toEqual({
        revision: aliased.revision,
        data: expectedAliases,
    });
});

it("merges aliases, evidence, marks and live references in one revision while preserving a restored speaker ID", async () => {
    const s = await server();
    const source = page("source", "Source facts");
    source.aliases = ["Quay", "Harbor"];
    source.sections[0] = {
        ...source.sections[0],
        provenance: ["source-event"],
        sources: [{ messageId: "s", index: 1, hash: "s" }],
        unsupported: true,
        pinned: true,
        locked: true,
    };
    source.sections.push({ ...source.sections[0], heading: "Access", body: "By boat" });
    const target = page("target", "Target facts");
    target.aliases = ["Harbor"];
    target.links = ["source", "other-page"];
    target.sections[0] = {
        ...target.sections[0],
        provenance: ["target-event"],
        sources: [{ messageId: "t", index: 0, hash: "t" }],
        updatedAt: 0,
        disputed: true,
        suppressed: true,
        userCorrected: true,
    };
    const e: MemoryEvent = {
        ...event("source-event"),
        participants: ["source", "target"],
        speakerId: "source",
        stateChanges: [{ pageId: "source", section: "Facts", before: "closed", after: "open", quote: "Open" }],
        knowledge: [{ pageId: "source", fact: "Open", stance: "knows", quote: "Open", knowers: ["source", "target"] }],
        relationshipShifts: [{ from: "source", to: "source", direction: "closer", note: "Trust" }],
        openThreads: { add: [{ title: "Return", who: ["source", "target"] }], close: [], transitions: [] },
    };
    const scene = { ...page("scene"), type: "scene" as const, participants: ["source", "target"] };
    const other = { ...page("other-page"), links: ["source", "target"] };
    const { revision, restored } = await answer(
        await s.json(`${base}/restore`, {
            pages: [source, target, scene, other],
            events: [e, event("target-event")],
            threads: [{ id: "thread", title: "Return", who: ["source", "target"], state: "open" }],
        }),
    );
    expect(restored).toBe(true);
    const merged = await answer(
        await s.json(`${base}/page-tools`, {
            revision,
            tool: { kind: "merge", sourceId: "source", targetId: "target" },
        }),
    );
    expect(merged.revision).toBe(revision.replace(/:1$/, ":2"));
    expect(merged.data).toMatchObject({
        id: "target",
        reshaped: true,
        aliases: ["Harbor", "Place source", "Quay"],
        links: ["other-page"],
    });
    expect(merged.data.sections).toEqual([
        {
            ...target.sections[0],
            body: "Target facts\n\nSource facts",
            provenance: ["target-event", "source-event"],
            sources: [...target.sections[0].sources, ...source.sections[0].sources],
            updatedAt: Date.now(),
            unsupported: true,
            pinned: true,
            locked: true,
        },
        source.sections[1],
    ]);
    const read = async (kind: string, id: string) =>
        (await answer(await s.request(`${base}/records/${kind}/${id}`))).data;
    expect(await read("pages", "source")).toEqual({ ...source, trashedAt: Date.now() });
    expect(await read("pages", "scene")).toEqual({ ...scene, participants: ["target"] });
    expect(await read("pages", "other-page")).toEqual({ ...other, links: ["target"] });
    expect(await read("events", "source-event")).toEqual({
        ...e,
        participants: ["target"],
        stateChanges: [{ ...e.stateChanges[0], pageId: "target" }],
        knowledge: [{ ...e.knowledge[0], pageId: "target", knowers: ["target"] }],
        relationshipShifts: [{ ...e.relationshipShifts[0], from: "target", to: "target" }],
        openThreads: { ...e.openThreads, add: [{ title: "Return", who: ["target"] }] },
    });
    expect(await read("threads", "thread")).toEqual({ id: "thread", title: "Return", who: ["target"], state: "open" });
});

it("keeps both relationships editable after linking a moved name, restoring its source and merging again", async () => {
    const s = await server();
    const character = (id: string): MemoryPage => ({ ...page(id), type: "character", title: id, sections: [] });
    let revision = s.write({ pages: ["Robert", "Bob", "Ada"].map(character) });
    const change = async (
        operation: { edit: StructuredMemoryEdit } | { tool: StructuredMemoryPageTool },
    ): Promise<MemoryPage> => {
        const route = "edit" in operation ? "edits" : "page-tools";
        const result = await answer(await s.json(`${base}/${route}`, { revision, ...operation }));
        revision = result.revision;
        return result.data;
    };
    const merge = () => change({ tool: { kind: "merge", sourceId: "Robert", targetId: "Bob" } });
    const original = await change({
        edit: {
            kind: "relationshipAdd",
            pageId: "Robert",
            target: { kind: "name", name: "Ada" },
            standing: "Childhood friend",
        },
    });
    const relationshipId = original.relationships![0].id;
    expect((await merge()).relationships![0].id).toBe(relationshipId);
    await change({
        edit: { kind: "relationshipEdit", pageId: "Bob", relationshipId, target: { kind: "page", pageId: "Ada" } },
    });
    await change({ tool: { kind: "untrash", pageId: "Robert" } });
    const merged = await merge();
    expect(merged.relationships).toHaveLength(2);
    const [linked, named] = merged.relationships!;
    expect(linked).toMatchObject({ id: relationshipId, target: { kind: "page", pageId: "Ada" } });
    expect(named.target).toEqual({ kind: "name", name: "Ada" });
    expect.soft(named.id).not.toBe(relationshipId);
    expect(merged.history.at(-1)).toMatchObject({ kind: "merge", relationshipId: named.id });

    const { pages, events } = await answer(await s.request(`${base}/package?includeTrash=1`));
    const destination = await server();
    const restored = await answer(await destination.json(`${base}/restore`, { pages, events, threads: [] }));
    expect(restored.restored).toBe(true);
    const removed = await answer(
        await destination.json(`${base}/edits`, {
            revision: restored.revision,
            edit: { kind: "relationshipDelete", pageId: "Bob", relationshipId: named.id },
        }),
    );
    expect(removed.data.relationships).toEqual([linked]);
});

it("refuses oversized merges, different types and scene tools without partial writes", async () => {
    const s = await server();
    const source = page("source");
    const target = page("target");
    const scene = { ...page("scene"), type: "scene" as const };
    for (const variant of ["body", "sections", "type"] as const) {
        const a = structuredClone(source);
        const b = structuredClone(target);
        if (variant === "body") a.sections[0].body = "x".repeat(STRUCTURED_MEMORY_LIMITS.sectionBodyChars);
        if (variant === "sections")
            a.sections = Array.from({ length: STRUCTURED_MEMORY_LIMITS.sectionsPerPage }, (_, i) => ({
                ...a.sections[0],
                heading: `Section ${i}`,
            }));
        if (variant === "type") b.type = "item";
        const revision = s.write({ pages: [a, b, scene], events: [{ ...event("e"), participants: ["source"] }] });
        const before = memorySnapshot(s, chatId);
        await answer(
            await s.json(`${base}/page-tools`, {
                revision,
                tool: { kind: "merge", sourceId: "source", targetId: "target" },
            }),
            400,
        );
        expect(memorySnapshot(s, chatId)).toEqual(before);
    }
    const revision = s.write({ pages: [source, target] });
    const before = memorySnapshot(s, chatId);
    for (const tool of [
        { kind: "trash", pageId: "scene" },
        { kind: "untrash", pageId: "scene" },
        { kind: "purge", pageId: "scene" },
        { kind: "purge", pageId: "source" },
        { kind: "merge", sourceId: "scene", targetId: "target" },
        { kind: "merge", sourceId: "source", targetId: "scene" },
        { kind: "split", pageId: "scene", headings: ["Facts"], title: "Copy", aliases: [] },
        { kind: "split", pageId: "source", headings: ["Facts"], title: "Copy", aliases: [] },
    ])
        await answer(await s.json(`${base}/page-tools`, { revision, tool }), 400);
    expect(memorySnapshot(s, chatId)).toEqual(before);
});

it("refuses page merges with 400 and zero partial writes when either page holds a locked legacy section for a merged entry slot", async () => {
    const s = await server();
    const lockedLoc: MemoryPage = {
        ...page("locked-loc"),
        title: "Old Dock",
        sections: [
            {
                heading: "features",
                body: "- Locked stone pier",
                provenance: [],
                sources: [],
                locked: true,
                updatedAt: 1,
            },
        ],
    };
    const entryLoc: MemoryPage = {
        ...page("entry-loc"),
        title: "New Dock",
        sections: [
            { heading: "overview", body: "Harbor berth", provenance: [], sources: [], locked: false, updatedAt: 1 },
        ],
        entries: [
            {
                id: "loc-e1",
                slot: "features",
                label: "Lantern",
                text: "Brass beacon",
                locked: false,
                updatedAt: 2,
                provenance: [],
                sources: [],
            },
        ],
    };
    let revision = s.write({ pages: [lockedLoc, entryLoc] });
    const before = memorySnapshot(s, chatId);
    for (const [sourceId, targetId] of [
        ["locked-loc", "entry-loc"],
        ["entry-loc", "locked-loc"],
    ]) {
        await answer(
            await s.json(`${base}/page-tools`, {
                revision,
                tool: { kind: "merge", sourceId, targetId },
            }),
            400,
        );
        expect(memorySnapshot(s, chatId)).toEqual(before);
    }

    // Disjoint slot entries and empty entries arrays merge cleanly over the same route.
    const disjointLoc: MemoryPage = {
        ...page("disjoint-loc"),
        title: "North Berth",
        sections: [
            { heading: "overview", body: "North harbor", provenance: [], sources: [], locked: false, updatedAt: 1 },
        ],
        entries: [
            {
                id: "loc-e2",
                slot: "occupants",
                label: "Dockmaster",
                text: "Keeps watch",
                locked: false,
                updatedAt: 2,
                provenance: [],
                sources: [],
            },
        ],
    };
    revision = s.write({ pages: [lockedLoc, disjointLoc] });
    const mergedDisjoint = await answer(
        await s.json(`${base}/page-tools`, {
            revision,
            tool: { kind: "merge", sourceId: "locked-loc", targetId: "disjoint-loc" },
        }),
    );
    expect(mergedDisjoint.data.sections.find((sec: { heading: string }) => sec.heading === "features")?.locked).toBe(
        true,
    );
    expect(mergedDisjoint.data.entries.map((item: { slot: string }) => item.slot)).toEqual(["occupants"]);

    const emptyEntriesLoc: MemoryPage = {
        ...page("empty-loc"),
        title: "Empty Berth",
        sections: [
            { heading: "overview", body: "Quiet berth", provenance: [], sources: [], locked: false, updatedAt: 1 },
        ],
        entries: [],
    };
    revision = s.write({ pages: [lockedLoc, emptyEntriesLoc] });
    const mergedEmpty = await answer(
        await s.json(`${base}/page-tools`, {
            revision,
            tool: { kind: "merge", sourceId: "empty-loc", targetId: "locked-loc" },
        }),
    );
    expect(mergedEmpty.data.sections.find((sec: { heading: string }) => sec.heading === "features")?.locked).toBe(true);
});

it("blocks reverts of redirected and joined relationships while leaving unrelated history usable", async () => {
    const s = await server();
    const character = (id: string): MemoryPage => ({ ...page(id), type: "character", title: id, sections: [] });
    const pages = ["Ada", "Bob", "Robert", "Cora"].map(character);
    const titles = new Map(pages.map(({ id, title }) => [id, title]));
    const changes: PageChanges = new Map();
    let seq = 0;
    const write = (from: string, to: string, standing: string, kind: "create" | "change" = "create") => {
        changeRelationship(
            changes,
            changes.get(from)?.page ?? character(from),
            { kind, target: { kind: "page", pageId: to }, standing },
            { eventId: "e", sources: [], at: 1, newId: () => `id-${++seq}` },
            pages,
            titles,
        );
        return changes.get(from)!.page.history.at(-1)!;
    };
    const first = write("Ada", "Bob", "Stranger");
    const bob = write("Ada", "Bob", "Acquaintance", "change");
    const robert = write("Ada", "Robert", "Old friend");
    const other = write("Ada", "Cora", "Colleague");
    write("Cora", "Robert", "Neighbor");
    const redirected = write("Cora", "Robert", "Cousin", "change");
    expect(redirected.relationshipBefore?.target).toMatchObject({ pageId: "Robert" });
    const revision = s.write({ pages: pages.map((p) => changes.get(p.id)?.page ?? p), events: [event("e")] });
    const locked = await answer(
        await s.json(`${base}/edits`, {
            revision,
            edit: { kind: "relationshipLock", pageId: "Ada", relationshipId: robert.relationshipId, locked: true },
        }),
    );
    const merged = await answer(
        await s.json(`${base}/page-tools`, {
            revision: locked.revision,
            tool: { kind: "merge", sourceId: "Robert", targetId: "Bob" },
        }),
    );
    const before = memorySnapshot(s, chatId);
    const revert = (pageId: string, historyId: string) =>
        s.json(`${base}/revert`, { revision: merged.revision, pageId, historyId });
    for (const row of [bob, robert, first]) {
        expect(await answer(await revert("Ada", row.id), 409)).toMatchObject({ reason: "superseded" });
    }
    expect(await answer(await revert("Cora", redirected.id), 409)).toMatchObject({ reason: "superseded" });
    expect(memorySnapshot(s, chatId)).toEqual(before);
    const undone = await answer(await revert("Ada", other.id));
    expect(undone.data.relationships).toMatchObject([
        { id: bob.relationshipId, target: { pageId: "Bob" }, standing: "Old friend", locked: true },
    ]);
});

it("blocks older reverts across moved and joined headings while allowing a later writer change to be undone", async () => {
    const s = await server();
    const source = page("source", "Source facts");
    source.aliases = ["Move me", "Keep me"];
    source.sections[0].provenance = ["e"];
    source.sections[0].sources = [{ messageId: "evidence", index: 0, hash: "evidence" }];
    source.sections.push({ ...source.sections[0], heading: "Access", body: "Boat" });
    const target = page("target", "Target facts");
    const entry = (id: string, heading: string): MemoryPage["history"][number] => ({
        id,
        heading,
        eventId: "e",
        kind: "change",
        before: { body: "Old text", provenance: [], sources: [] },
        highlighted: true,
        at: 1,
    });
    source.history = [entry("source-facts", "Facts"), entry("source-access", "Access")];
    // A removed target section also has old history: moving that heading must block its resurrection.
    target.history = [entry("target-facts", "Facts"), entry("target-access", "Access")];
    const originalEvent = { ...event("e"), participants: ["source"] };
    let revision = s.write({ pages: [source, target], events: [originalEvent] });
    const merged = await answer(
        await s.json(`${base}/page-tools`, {
            revision,
            tool: { kind: "merge", sourceId: "source", targetId: "target" },
        }),
    );
    for (const historyId of ["target-facts", "target-access"]) {
        expect(
            await answer(
                await s.json(`${base}/revert`, { revision: merged.revision, pageId: "target", historyId }),
                409,
            ),
        ).toMatchObject({ reason: "superseded" });
    }
    for (const h of (merged.data as MemoryPage).history.filter(({ kind }) => kind === "merge"))
        await answer(
            await s.json(`${base}/revert`, { revision: merged.revision, pageId: "target", historyId: h.id }),
            400,
        );
    const changes: PageChanges = new Map();
    changeSection(
        changes,
        merged.data,
        { heading: "Facts", body: "Later writer text", kind: "change" },
        { eventId: "e", sources: [], at: 2, newId: () => "later" },
    );
    revision = s.write({ pages: [changes.get("target")!.page] });
    const undone = await answer(await s.json(`${base}/revert`, { revision, pageId: "target", historyId: "later" }));
    expect(undone.data.sections[0].body).toBe("Target facts\n\nSource facts");
    // Restore the original source as a separate live page to exercise the split's history barrier.
    revision = s.write({ pages: [source], events: [originalEvent] });
    const split = await answer(
        await s.json(`${base}/page-tools`, {
            revision,
            tool: { kind: "split", pageId: "source", headings: ["Facts"], title: "New place", aliases: ["Move me"] },
        }),
    );
    expect(split.data).toMatchObject({
        type: "location",
        title: "New place",
        aliases: ["Move me"],
        sections: [source.sections[0]],
        reshaped: true,
    });
    const remaining = (await answer(await s.request(`${base}/records/pages/source`))).data as MemoryPage;
    expect(remaining).toMatchObject({ aliases: ["Keep me"], sections: [source.sections[1]], reshaped: true });
    expect(
        await answer(
            await s.json(`${base}/revert`, { revision: split.revision, pageId: "source", historyId: "source-facts" }),
            409,
        ),
    ).toMatchObject({ reason: "superseded" });
    for (const p of [remaining, split.data as MemoryPage])
        for (const h of p.history.filter(({ kind }) => kind === "split"))
            await answer(
                await s.json(`${base}/revert`, { revision: split.revision, pageId: p.id, historyId: h.id }),
                400,
            );
    expect((await answer(await s.request(`${base}/records/events/e`))).data).toEqual(originalEvent);
});

it("keeps trash out of packages and copies, refuses edits, restores current evidence flags and purges only trash", async () => {
    const s = await server();
    const p = page("p", "Remember me");
    p.sections[0].provenance = ["e"];
    p.history = [
        { id: "writer", heading: "Facts", before: null, kind: "change", eventId: "e", highlighted: true, at: 1 },
    ];
    const revision = s.write({ pages: [p], events: [event("e")] });
    const tool = async (kind: string) =>
        answer(
            await s.json(`${base}/page-tools`, {
                revision: s.store.memory.readContents(characterId, chatId)!.revision,
                tool: { kind, pageId: "p" },
            }),
        );
    const trashed = await tool("trash");
    expect(trashed.revision).not.toBe(revision);
    expect(await answer(await s.request(base))).toMatchObject({ pages: [], trash: [{ id: "p", title: "Place p" }] });
    expect((await answer(await s.request(`${base}/package`))).pages).toEqual([]);
    expect((await answer(await s.request(`${base}/records/pages/p`))).data).toEqual({ ...p, trashedAt: Date.now() });
    await answer(
        await s.json(`${base}/edits`, {
            revision: trashed.revision,
            edit: { kind: "section", pageId: "p", heading: "Facts", body: "Wrong" },
        }),
        400,
    );
    await answer(await s.json(`${base}/revert`, { revision: trashed.revision, pageId: "p", historyId: "writer" }), 400);
    const other = base.replace(encodeURIComponent(chatId), "other");
    await answer(await s.json(`${other}/inherit`, { sourceChatId: chatId }));
    expect(await answer(await s.request(other))).toMatchObject({ pages: [], trash: [] });
    s.write({ remove: { events: ["e"] } });
    // A trash-only destination still has rows, so a chat-file restore must not fill it.
    expect(
        await answer(await s.json(`${base}/restore`, { pages: [page("injected")], events: [], threads: [] })),
    ).toMatchObject({ restored: false });
    s.write({ events: [{ ...event("e"), status: "retracted" }] });
    const restored = await tool("untrash");
    expect(restored.data).toEqual({ ...p, sections: [{ ...p.sections[0], unsupported: true }] });
    expect(await answer(await s.request(base))).toMatchObject({ pages: [{ id: "p" }], trash: [] });
    await answer(
        await s.json(`${base}/page-tools`, { revision: restored.revision, tool: { kind: "purge", pageId: "p" } }),
        400,
    );
    await tool("trash");
    expect((await tool("purge")).data).toBeNull();
    await answer(await s.request(`${base}/records/pages/p`), 404);
    expect((await answer(await s.request(`${base}/records/events/e`))).data.status).toBe("retracted");
});

it("classifies trashed pending-patch targets as held without loading their page records", async ({
    onTestFinished,
}) => {
    const s = await server();
    const trashed = { ...page("trashed"), trashedAt: 1 };
    const pending = (id: string, pageId: string) => ({
        ...event(id),
        pendingPatch: { targets: [{ pageId, reason: "New facts" }] },
    });
    s.write({
        pages: [trashed, page("live")],
        events: [pending("held", trashed.id), pending("actionable", "live"), pending("missing", "purged")],
    });
    const pageReads: unknown[] = [];
    const get = StatementSync.prototype.get;
    // The route has its own store connection. Observe its full-record reads at SQLite.
    const read = vi.spyOn(StatementSync.prototype, "get").mockImplementation(function (this: StatementSync, ...args) {
        if (/\bSELECT data FROM memory_pages\b/.test(this.sourceSQL)) pageReads.push(args[1]);
        return get.apply(this, args);
    });
    onTestFinished(() => read.mockRestore());

    expect(await answer(await s.request(base))).toMatchObject({
        trash: [{ id: trashed.id }],
        pendingPatchStatus: { actionable: 1, held: 1 },
    });
    expect(pageReads).not.toContain(trashed.id);
});

it("reports stored Page Trash bytes and updates contents after age-based and all-page pruning", async () => {
    const s = await server();
    const prune = `${base}/trash/prune`;
    const cutoff = Date.now() - 30 * 86_400_000;
    const old = { ...page("old"), trashedAt: cutoff };
    old.history = [
        {
            id: "change",
            heading: "Facts",
            before: { body: "이전 기록", provenance: [], sources: [] },
            kind: "change",
            eventId: "e",
            highlighted: true,
            at: 1,
        },
    ];
    const newer = { ...page("newer"), trashedAt: cutoff + 1 };
    const live = page("live");
    s.write({ pages: [live] });
    expect(await answer(await s.request(base))).toMatchObject({ trash: [], trashBytes: 0 });

    const revision = s.write({ pages: [old, newer] });
    const total = bytes(old) + bytes(newer);
    const listed = await answer(await s.request(base));
    expect(listed).toMatchObject({ revision, trashBytes: total });
    expect(listed.trash).toEqual([
        { id: old.id, title: old.title },
        { id: newer.id, title: newer.title },
    ]);
    expect(s.store.memory.trashStats(characterId, chatId)).toEqual({ count: 2, trashBytes: total });

    const aged = await answer(await s.json(prune, { revision, mode: "olderThan", maxAgeDays: 30 }));
    expect(aged).toEqual({ revision: expect.any(String), removed: 1, trashBytes: bytes(newer) });
    expect(aged.revision).not.toBe(revision);
    await answer(await s.request(`${base}/records/pages/${old.id}`), 404);
    expect(await answer(await s.request(base))).toMatchObject({
        revision: aged.revision,
        pages: [{ id: live.id }],
        trash: [{ id: newer.id }],
        trashBytes: bytes(newer),
    });

    const emptied = await answer(await s.json(prune, { revision: aged.revision, mode: "all" }));
    expect(emptied).toEqual({ revision: expect.any(String), removed: 1, trashBytes: 0 });
    expect(emptied.revision).not.toBe(aged.revision);
    await answer(await s.request(`${base}/records/pages/${newer.id}`), 404);
    expect(await answer(await s.request(base))).toMatchObject({
        revision: emptied.revision,
        pages: [{ id: live.id }],
        trash: [],
        trashBytes: 0,
    });
});

it("validates Page Trash prune bodies before enforcing epoch, revision and fence checks", async () => {
    const s = await server();
    const prune = `${base}/trash/prune`;
    const stale = s.store.memory.readContents(characterId, chatId)!.revision;
    const trashed = { ...page("trash"), trashedAt: 1 };
    const revision = s.write({ pages: [trashed] });
    const all = { revision, mode: "all" };
    const olderThan = { revision, mode: "olderThan" };
    const wrongEpoch = "wrong-epoch";
    for (const body of [
        [],
        { mode: "all" },
        { ...all, mode: "unknown" },
        olderThan,
        ...[0, 3651, 1.5, "30"].map((maxAgeDays) => ({ ...olderThan, maxAgeDays })),
    ]) {
        const response = await s.json(prune, body, {}, wrongEpoch);
        expect(response.status, JSON.stringify(body)).toBe(400);
    }
    expect(await answer(await s.json(prune, all, {}, wrongEpoch), 412)).toMatchObject({ error: "EpochMismatch" });
    expect(await answer(await s.json(prune, { ...all, revision: stale }), 409)).toMatchObject({ revision });
    stageRun(s);
    expect(await answer(await s.json(prune, all), 409)).toMatchObject({ reason: "fenced" });
    expect(await answer(await s.json(`${missingChatBase}/trash/prune`, all), 404)).toMatchObject({
        reason: "chatGone",
    });
    expect(await answer(await s.request(base))).toMatchObject({
        revision,
        trash: [{ id: trashed.id }],
        trashBytes: bytes(trashed),
    });
});

it("imports readable files with individual refusals and leaves every occupied or held chat untouched", async () => {
    const s = await server();
    const revision = s.store.memory.readContents(characterId, chatId)!.revision;
    const result = await answer(
        await s.json(`${base}/import`, {
            revision,
            files: [importPageFile, { path: "pages/location/broken.md", text: "not a page" }],
        }),
    );
    expect(result).toMatchObject({
        imported: { pages: 1, events: 0, threads: 0 },
        refusals: [{ file: "pages/location/broken.md", reason: "unreadable" }],
    });
    expect((await answer(await s.request(`${base}/records/pages/imported`))).data).toEqual({
        ...page("imported", "Imported text"),
        title: "Imported",
    });
    for (const existing of [
        { pages: [page("occupied")] },
        { pages: [{ ...page("trash"), trashedAt: 1 }] },
        { events: [event("occupied")] },
        { threads: [{ id: "occupied", title: "Return", state: "open" as const, who: [] }] },
        { runs: [run("occupied", "recorded")] },
        null,
    ]) {
        const occupied = await server();
        if (existing) occupied.write(existing);
        else
            storeAdoptionChat(occupied, {
                summaries: [{ text: "Still waiting for adoption", chatMemos: ["m0"], isImportant: false }],
            });
        const before = memorySnapshot(occupied, chatId);
        const trash = occupied.store.memory.readRecord(characterId, chatId, "pages", "trash");
        expect(
            await answer(
                await occupied.json(`${base}/import`, { revision: before.contents.revision, files: [importPageFile] }),
            ),
        ).toEqual({ revision: before.contents.revision, imported: false, refusals: [] });
        expect(memorySnapshot(occupied, chatId)).toEqual(before);
        expect(occupied.store.memory.readRecord(characterId, chatId, "pages", "trash")).toEqual(trash);
    }
});

it("stores a new note and added section without evidence, keeps them supported after retraction and refuses additions in trash", async () => {
    const s = await server();
    const witnessed = page("witnessed");
    witnessed.sections[0].provenance = ["e"];
    const revision = s.write({ pages: [witnessed], events: [event("e")] });
    const tool = { kind: "create", title: "  Travel notes  ", heading: "  Route  ", body: "Bring a map." };
    const created = await answer(await s.json(`${base}/page-tools`, { revision, tool }));
    expect(created.revision).not.toBe(revision);
    const firstSection = {
        heading: "Route",
        body: "Bring a map.",
        provenance: [],
        sources: [],
        locked: false,
        userCorrected: true,
        updatedAt: Date.now(),
    };
    expect(created.data).toEqual({
        id: expect.any(String),
        type: "note",
        title: "Travel notes",
        aliases: [],
        contextMode: "auto",
        namedByUser: true,
        sections: [firstSection],
        links: [],
        history: [
            { id: expect.any(String), heading: null, before: null, kind: "create", highlighted: false, at: Date.now() },
        ],
    });
    const pageId = created.data.id;
    const readNote = async () => answer(await s.request(`${base}/records/pages/${pageId}`));
    expect(await readNote()).toMatchObject({ revision: created.revision, data: created.data });
    await answer(await s.json(`${base}/page-tools`, { revision: created.revision, tool }), 400);
    expect((await readNote()).revision).toBe(created.revision);

    const added = await answer(
        await s.json(`${base}/edits`, {
            revision: created.revision,
            edit: { kind: "sectionAdd", pageId, heading: "  Supplies  ", body: "Pack water." },
        }),
    );
    expect(added.kind).toBe("pages");
    expect(added.revision).not.toBe(created.revision);
    expect(added.data).toEqual({
        ...created.data,
        sections: [firstSection, { ...firstSection, heading: "Supplies", body: "Pack water." }],
        history: [
            ...created.data.history,
            {
                id: expect.any(String),
                heading: "Supplies",
                before: null,
                kind: "edit",
                highlighted: false,
                at: Date.now(),
            },
        ],
    });
    expect(await readNote()).toMatchObject({ revision: added.revision, data: added.data });
    const retracted = await answer(
        await s.json(`${base}/edits`, {
            revision: added.revision,
            edit: { kind: "event", eventId: "e", repair: "retract" },
        }),
    );
    expect(retracted.data.status).toBe("retracted");
    expect((await readNote()).data.sections).toEqual([
        firstSection,
        { ...firstSection, heading: "Supplies", body: "Pack water." },
    ]);
    // This section has evidence to lose, proving the retraction did run the unsupported check.
    expect((await answer(await s.request(`${base}/records/pages/witnessed`))).data.sections[0].unsupported).toBe(true);
    expect((await answer(await s.request(base))).unsupportedPages).toEqual(["witnessed"]);

    const trashed = await answer(
        await s.json(`${base}/page-tools`, {
            revision: retracted.revision,
            tool: { kind: "trash", pageId },
        }),
    );
    await answer(
        await s.json(`${base}/edits`, {
            revision: trashed.revision,
            edit: { kind: "sectionAdd", pageId, heading: "Weather", body: "Expect rain." },
        }),
        400,
    );
    expect(await readNote()).toMatchObject({ revision: trashed.revision, data: trashed.data });
});

it("requires the current revision and an open fence for note creation and section addition", async () => {
    const s = await server();
    const staleRevision = s.store.memory.readContents(characterId, chatId)!.revision;
    let revision = s.write({ pages: [{ ...page("p"), type: "note" }] });
    const writes = [
        {
            route: "page-tools",
            value: { tool: { kind: "create", title: "Travel notes", heading: "Route", body: "Bring a map." } },
        },
        {
            route: "edits",
            value: { edit: { kind: "sectionAdd", pageId: "p", heading: "Route", body: "Bring a map." } },
        },
    ];
    const before = memorySnapshot(s, chatId);
    for (const { route, value } of writes) {
        expect(
            await answer(await s.json(`${base}/${route}`, { revision: staleRevision, ...value }), 409),
        ).toMatchObject({ revision });
    }
    expect(memorySnapshot(s, chatId)).toEqual(before);
    stageRun(s);
    for (const { route, value } of writes) {
        expect(await answer(await s.json(`${base}/${route}`, { revision, ...value }), 409)).toMatchObject({
            reason: "fenced",
        });
    }
    expect(memorySnapshot(s, chatId)).toEqual(before);
    s.store.memory.rebuild.abandon(characterId, chatId, s.epoch);
    for (const { route, value } of writes) {
        const accepted = await answer(await s.json(`${base}/${route}`, { revision, ...value }));
        expect(accepted.revision).not.toBe(revision);
        revision = accepted.revision;
    }
});

it("refuses note creation while HypaV3 summaries await a choice and leaves them available to adopt", async () => {
    const s = await server();
    storeAdoptionChat(s, {
        summaries: [{ text: "The travelers reached the harbor.", chatMemos: ["m0", "m1"], isImportant: false }],
    });
    const before = memorySnapshot(s, chatId);
    const stored = s.store.readChatSource(characterId, chatId);
    expect((await answer(await s.request(base))).adoption.adoptable).toBe(1);
    await answer(
        await s.json(`${base}/page-tools`, {
            revision: before.contents.revision,
            tool: { kind: "create", title: "Travel notes", heading: "Route", body: "Bring a map." },
        }),
        400,
    );
    expect(memorySnapshot(s, chatId)).toEqual(before);
    expect(s.store.readChatSource(characterId, chatId)).toEqual(stored);
    expect((await answer(await s.request(base))).adoption.adoptable).toBe(1);
    expect(await answer(await s.request(`${base}/adopt`, { method: "POST" }))).toMatchObject({ adopted: 1, stale: 0 });
});

it("creates a typed page a person named and adds a thread naming it, both without an event", async () => {
    const s = await server();
    const revision = s.store.memory.readContents(characterId, chatId)!.revision;
    const tool = { kind: "create", type: "item", title: "Brass key", heading: "overview", body: "Opens the cellar." };
    const created = await answer(await s.json(`${base}/page-tools`, { revision, tool }));
    expect(created.data).toMatchObject({ type: "item", title: "Brass key", namedByUser: true });
    await answer(await s.json(`${base}/page-tools`, { revision: created.revision, tool }), 400);
    await answer(
        await s.json(`${base}/page-tools`, { revision: created.revision, tool: { ...tool, type: "scene" } }),
        400,
    );

    const edit = { kind: "threadAdd", title: "  Who hid the key?  ", who: [created.data.id], reminder: { from: "m1" } };
    const stale = await answer(await s.json(`${base}/edits`, { revision, edit }), 409);
    expect(stale).toMatchObject({ revision: created.revision });
    const added = await answer(await s.json(`${base}/edits`, { revision: created.revision, edit }));
    expect(added).toEqual({
        revision: expect.any(String),
        kind: "threads",
        data: {
            id: expect.any(String),
            title: "Who hid the key?",
            who: [created.data.id],
            state: "open",
            reminder: { from: "m1" },
        },
    });
    expect(await answer(await s.request(`${base}/records/threads/${added.data.id}`))).toEqual({
        revision: added.revision,
        data: added.data,
    });
    expect((await answer(await s.request(base))).threads).toMatchObject([
        { id: added.data.id, title: "Who hid the key?", state: "open" },
    ]);
    const before = memorySnapshot(s, chatId);
    for (const refused of [edit, { ...edit, title: "Another question", who: ["gone"] }, { ...edit, title: " " }]) {
        await answer(await s.json(`${base}/edits`, { revision: added.revision, edit: refused }), 400);
    }
    expect(memorySnapshot(s, chatId)).toEqual(before);
    stageRun(s);
    expect(
        await answer(
            await s.json(`${base}/edits`, { revision: added.revision, edit: { ...edit, title: "Another question" } }),
            409,
        ),
    ).toMatchObject({ reason: "fenced" });
});

it("refuses an added thread while HypaV3 summaries await a choice and leaves them available to adopt", async () => {
    const s = await server();
    storeAdoptionChat(s, {
        summaries: [{ text: "The travelers reached the harbor.", chatMemos: ["m0", "m1"], isImportant: false }],
    });
    const before = memorySnapshot(s, chatId);
    await answer(
        await s.json(`${base}/edits`, {
            revision: before.contents.revision,
            edit: { kind: "threadAdd", title: "Who hid the key?", who: [] },
        }),
        400,
    );
    expect(memorySnapshot(s, chatId)).toEqual(before);
    expect((await answer(await s.request(base))).adoption.adoptable).toBe(1);
});

it("checks epochs, fences, revisions and body limits before page tools or imports can write", async () => {
    for (const kind of ["trash", "rename", "aliases", "import"] as const) {
        const route = kind === "import" ? "import" : "page-tools";
        const s = await server({ routeLimits: { memoryRestoreBodyBytes: 1024 } });
        const revision =
            route === "page-tools"
                ? s.write({ pages: [page("p")] })
                : s.store.memory.readContents(characterId, chatId)!.revision;
        const body =
            route === "page-tools"
                ? {
                      revision,
                      tool: {
                          kind,
                          pageId: "p",
                          ...(kind === "rename"
                              ? { title: "Harbor" }
                              : kind === "aliases"
                                ? { aliases: ["Port"] }
                                : {}),
                      },
                  }
                : { revision, files: [importPageFile] };
        const before = memorySnapshot(s, chatId);
        for (const epoch of [null, "wrong-epoch"]) {
            expect(
                await answer(
                    await s.request(
                        `${base}/${route}`,
                        { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
                        epoch,
                    ),
                    412,
                ),
            ).toMatchObject({ error: "EpochMismatch" });
        }
        expect(
            await answer(await s.json(`${base}/${route}`, { ...body, revision: "old-revision" }), 409),
        ).toMatchObject({ revision });
        stageRun(s);
        expect(await answer(await s.json(`${base}/${route}`, body), 409)).toMatchObject({ reason: "fenced" });
        s.store.memory.rebuild.abandon(characterId, chatId, s.epoch);
        await answer(
            await s.json(`${base}/${route}`, { ...body, padding: "x".repeat(route === "import" ? 1024 : 70_000) }),
            413,
        );
        expect(memorySnapshot(s, chatId)).toEqual(before);
        const accepted = await answer(await s.json(`${base}/${route}`, body));
        expect(accepted.revision).not.toBe(revision);
    }
});

it("finishes each page tool and import before a competing microtask can take the chat", async () => {
    for (const route of ["page-tools", "import"]) {
        const s = await server();
        const revision =
            route === "page-tools"
                ? s.write({ pages: [page("p")] })
                : s.store.memory.readContents(characterId, chatId)!.revision;
        const body =
            route === "page-tools"
                ? { revision, tool: { kind: "trash", pageId: "p" } }
                : { revision, files: [importPageFile] };
        let queued = false;
        let atHandoff: unknown;
        const get = StatementSync.prototype.get;
        // SQLite is the I/O boundary. Queue a competing operation when the fence reads its rebuild row.
        const spy = vi.spyOn(StatementSync.prototype, "get").mockImplementation(function (
            this: StatementSync,
            ...args
        ) {
            const result = get.apply(this, args);
            if (!queued && /FROM memory_rebuilds\b/.test(this.sourceSQL)) {
                queued = true;
                queueMicrotask(() => {
                    atHandoff = s.store.memory.readRecord(
                        characterId,
                        chatId,
                        "pages",
                        route === "page-tools" ? "p" : "imported",
                    )?.data;
                    stageRun(s);
                });
            }
            return result;
        });
        try {
            await answer(await s.json(`${base}/${route}`, body));
        } finally {
            spy.mockRestore();
        }
        expect(queued).toBe(true);
        expect(atHandoff).toMatchObject(
            route === "page-tools" ? { id: "p", trashedAt: Date.now() } : { id: "imported" },
        );
    }
});

it("manages held candidates through dismiss, restore, promote, reuse, remove, clearDismissed, and clear", async () => {
    const s = await server();
    const existing = { ...page("existing", "Known tower"), type: "location" as const, title: "Black Citadel" };
    const e1 = event("e1");
    const held = [
        {
            id: "h-item",
            type: "item" as const,
            title: "Sun Amulet",
            aliases: ["Solar Charm"],
            reason: "Wards off shadows",
            bestConfidence: 0.7,
            lastConfidence: 0.7,
            mentions: 2,
            lastEventId: e1.id,
            firstAt: 10,
            lastAt: 20,
        },
        {
            id: "h-dup",
            type: "location" as const,
            title: "Black Citadel",
            aliases: [],
            reason: "Already exists",
            bestConfidence: 0.6,
            lastConfidence: 0.6,
            mentions: 1,
            firstAt: 10,
            lastAt: 10,
        },
        {
            id: "h-drop",
            type: "faction" as const,
            title: "Night Guild",
            aliases: [],
            reason: "Brief rumor",
            bestConfidence: 0.5,
            lastConfidence: 0.5,
            mentions: 1,
            firstAt: 10,
            lastAt: 10,
        },
    ];
    let revision = s.write({ pages: [existing], events: [e1], heldCandidates: held });

    // Stale revision is refused 409.
    await answer(await s.json(`${base}/held`, { revision: "stale", action: "dismiss", id: "h-drop" }), 409);

    // Dismiss then restore.
    const dismissed = await answer(await s.json(`${base}/held`, { revision, action: "dismiss", id: "h-drop" }));
    revision = dismissed.revision;
    expect(dismissed.heldCandidates.find((entry: { id: string }) => entry.id === "h-drop")?.dismissed).toBe(true);

    const restored = await answer(await s.json(`${base}/held`, { revision, action: "restore", id: "h-drop" }));
    revision = restored.revision;
    expect(restored.heldCandidates.find((entry: { id: string }) => entry.id === "h-drop")?.dismissed).toBeUndefined();

    // Promote creates a new page with overview section and event provenance, removing the held entry.
    const promoted = await answer(await s.json(`${base}/held`, { revision, action: "promote", id: "h-item" }));
    revision = promoted.revision;
    expect(promoted.page).toMatchObject({
        type: "item",
        title: "Sun Amulet",
        aliases: ["Solar Charm"],
        namedByUser: true,
        sections: [{ heading: "overview", body: "Wards off shadows", provenance: [e1.id] }],
    });
    expect(promoted.heldCandidates.map((entry: { id: string }) => entry.id)).toEqual(["h-dup", "h-drop"]);

    // Promoting an entry matching an existing live page reuses that page without duplicating it.
    const reused = await answer(await s.json(`${base}/held`, { revision, action: "promote", id: "h-dup" }));
    revision = reused.revision;
    expect(reused.page.id).toBe(existing.id);
    expect(reused.heldCandidates.map((entry: { id: string }) => entry.id)).toEqual(["h-drop"]);

    // Dismiss and clearDismissed empties the holdbox.
    const dismissedAgain = await answer(await s.json(`${base}/held`, { revision, action: "dismiss", id: "h-drop" }));
    const clearedDismissed = await answer(
        await s.json(`${base}/held`, { revision: dismissedAgain.revision, action: "clearDismissed" }),
    );
    expect(clearedDismissed.heldCandidates).toEqual([]);

    // A re-record can retract a held proposal's only source before promotion.
    const retractedRevision = s.write({
        events: [{ ...event("old"), status: "retracted" }],
        heldCandidates: [{ ...held[2], lastEventId: "old" }],
    });
    const flagged = await answer(
        await s.json(`${base}/held`, { revision: retractedRevision, action: "promote", id: "h-drop" }),
    );
    expect(flagged.page.sections).toMatchObject([{ provenance: ["old"], unsupported: true }]);
    expect(s.store.memory.readRecord(characterId, chatId, "pages", flagged.page.id)?.data).toEqual(flagged.page);

    // Clear route also empties remaining held candidates.
    const seededRev = s.write({ heldCandidates: [held[2]] });
    const cleared = await answer(await s.json(`${base}/clear`, { revision: seededRev }));
    expect(cleared.cleared).toBe(true);
    expect((await answer(await s.request(base))).heldCandidates).toEqual([]);
});
