// @vitest-environment node
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { expect, it } from "vitest";
import type { MemoryFact, MemoryPage } from "../../../shared/structuredMemory.ts";
import {
    answer,
    base,
    characterId,
    chatId,
    event,
    observeMemoryRows,
    page,
    server,
    setupStructuredMemoryRoutes,
} from "./structuredMemoryRoutesHarness.ts";
import { readMemoryRecords } from "../prompt/memory/structured/step.ts";

setupStructuredMemoryRoutes();

const charPage = (id: string, title: string): MemoryPage => ({
    ...page(id, "Watchman"),
    type: "character",
    title,
    sections: [{ heading: "identity", body: "Watchman", provenance: [], sources: [], locked: false, updatedAt: 1 }],
});

it("paginates /facts, reads specific ids, and rejects stale cursor revisions with 409", async () => {
    const s = await server({ routeLimits: { memoryPackageRoundBytes: 1 } });
    const f1: MemoryFact = {
        id: "f1",
        fact: "Harbor vault opens at dawn",
        visibility: "common",
        holders: [],
        quote: "At dawn.",
        provenance: [],
        sources: [],
        locked: false,
        updatedAt: 1,
    };
    const f2: MemoryFact = {
        ...f1,
        id: "f2",
        fact: "Second secret fact",
        visibility: "secret",
        holders: [{ pageId: "ada", stance: "knows" }],
        updatedAt: 2,
    };
    const scene = { ...page("place", "Scene body"), type: "scene" as const, participants: ["ada"] };
    const revision = s.write({ pages: [charPage("ada", "Ada"), scene], facts: [f1, f2] });

    const first = await answer(await s.request(`${base}/facts`));
    expect(first).toEqual({ revision, facts: [f1], next: 2, rebuild: null });
    const onStage = await answer(await s.request(`${base}/facts?sceneParticipants=1`));
    expect(onStage).toEqual({ ...first, sceneParticipants: ["ada"] });
    const second = await answer(
        await s.request(
            `${base}/facts?${new URLSearchParams({ cursor: String(first.next), revision, sceneParticipants: "1" })}`,
        ),
    );
    expect(second).toEqual({ revision, facts: [f2], next: null, rebuild: null });

    await answer(await s.request(`${base}/facts?${new URLSearchParams({ cursor: "2", revision: "stale" })}`), 409);

    const byIds = await answer(await s.request(`${base}/facts?${new URLSearchParams({ ids: "f2" })}`));
    expect(byIds).toEqual({ revision, facts: [f2], next: null, rebuild: null });
    for (const ids of ["", "f2,", Array.from({ length: 21 }, (_, i) => `f${i}`).join(",")]) {
        await answer(await s.request(`${base}/facts?${new URLSearchParams({ ids })}`), 400);
    }
});

it("keeps facts readable when the optional scene cannot be parsed", async () => {
    const s = await server();
    const revision = s.write({ pages: [{ ...page("scene", "Body"), type: "scene" }] });
    const db = new DatabaseSync(path.join(s.savePath, "data", "resources.sqlite"));
    try {
        db.prepare("UPDATE memory_pages SET data = ? WHERE id = ?").run("invalid", "scene");
    } finally {
        db.close();
    }
    const result = await answer(await s.request(`${base}/facts?sceneParticipants=1`));
    expect(result).toEqual({ revision, facts: [], sceneParticipants: [], next: null, rebuild: null });
});

it("applies all seven fact edit operations through /edits and updates health unsupportedFacts", async () => {
    const s = await server();
    let revision = s.write({
        pages: [charPage("ada", "Ada"), charPage("ben", "Ben"), { ...page("harbor", "Harbor"), title: "Harbor" }],
        events: [event("e1")],
    });

    const added = await answer(
        await s.json(`${base}/edits`, {
            revision,
            edit: {
                kind: "factAdd",
                fact: "Beacon has a hidden stair",
                visibility: "secret",
                subjectPageId: "harbor",
                holders: [{ pageId: "ada", stance: "believes" }],
            },
        }),
    );
    expect(added.kind).toBe("facts");
    expect(added.data).toMatchObject({
        fact: "Beacon has a hidden stair",
        visibility: "secret",
        subjectPageId: "harbor",
        holders: [{ pageId: "ada", stance: "believes" }],
        userCorrected: true,
    });
    const factId = added.data.id as string;
    revision = added.revision;

    const edited = await answer(
        await s.json(`${base}/edits`, {
            revision,
            edit: {
                kind: "factEdit",
                factId,
                fact: "Beacon hides an iron stair",
                visibility: "common",
                subjectPageId: null,
                holders: [
                    { pageId: "ada", stance: "knows" },
                    { pageId: "ben", stance: "believes" },
                ],
            },
        }),
    );
    expect(edited.data).toMatchObject({
        fact: "Beacon hides an iron stair",
        visibility: "common",
        holders: [
            { pageId: "ada", stance: "knows" },
            { pageId: "ben", stance: "believes" },
        ],
    });
    expect(edited.data.subjectPageId).toBeUndefined();
    revision = edited.revision;

    const locked = await answer(
        await s.json(`${base}/edits`, { revision, edit: { kind: "factLock", factId, locked: true } }),
    );
    expect(locked.data.locked).toBe(true);
    revision = locked.revision;

    const suppressed = await answer(
        await s.json(`${base}/edits`, { revision, edit: { kind: "factSuppress", factId, suppressed: true } }),
    );
    expect(suppressed.data.suppressed).toBe(true);

    // Seed an unsupported fact so factKeep can test both preserve=false and preserve=true.
    const orphanA: MemoryFact = {
        id: "orphan-a",
        fact: "Orphan fact A",
        visibility: "common",
        holders: [],
        quote: "Orphan A",
        provenance: ["gone"],
        sources: [],
        locked: false,
        unsupported: true,
        updatedAt: 1,
    };
    const orphanB: MemoryFact = { ...orphanA, id: "orphan-b", fact: "Orphan fact B", unsupported: true };
    revision = s.write({ facts: [orphanA, orphanB] });
    expect((await answer(await s.request(base))).health.unsupportedFacts).toBe(2);

    const keptClear = await answer(
        await s.json(`${base}/edits`, { revision, edit: { kind: "factKeep", factId: "orphan-a", preserve: false } }),
    );
    expect(keptClear.data.unsupported).toBeUndefined();
    expect(keptClear.data.userCorrected).toBeUndefined();
    revision = keptClear.revision;

    const keptPreserve = await answer(
        await s.json(`${base}/edits`, { revision, edit: { kind: "factKeep", factId: "orphan-b", preserve: true } }),
    );
    expect(keptPreserve.data.unsupported).toBeUndefined();
    expect(keptPreserve.data.userCorrected).toBe(true);
    expect((await answer(await s.request(base))).health.unsupportedFacts).toBeUndefined();
    revision = keptPreserve.revision;

    const released = await answer(
        await s.json(`${base}/edits`, { revision, edit: { kind: "factRelease", factId: "orphan-b" } }),
    );
    expect(released.data.userCorrected).toBeUndefined();
    revision = released.revision;

    const deleted = await answer(await s.json(`${base}/edits`, { revision, edit: { kind: "factDelete", factId } }));
    expect(deleted).toEqual({ revision: deleted.revision, kind: "facts", data: null });
    expect(s.store.memory.readRecord(characterId, chatId, "facts", factId)).toBeNull();
});

it("stores what only old events know with a person's first fact and never brings deleted facts back", async () => {
    const s = await server();
    const knowledge = [
        { pageId: "ada", fact: "The crown is fake", stance: "knows" as const, quote: "Paste!", knowers: ["ada"] },
    ];
    let revision = s.write({ pages: [charPage("ada", "Ada")], events: [{ ...event("old"), knowledge }] });
    const added = await answer(
        await s.json(`${base}/edits`, {
            revision,
            edit: { kind: "factAdd", fact: "Beacon has a hidden stair", visibility: "common", holders: [] },
        }),
    );
    const { facts } = await answer(await s.request(`${base}/facts`));
    expect(facts).toMatchObject([{ fact: "The crown is fake", visibility: "secret", provenance: ["old"] }, added.data]);
    ({ revision } = added);
    for (const { id } of facts) {
        const edit = { kind: "factDelete", factId: id };
        ({ revision } = await answer(await s.json(`${base}/edits`, { revision, edit })));
    }
    expect(readMemoryRecords(s.store, characterId, chatId).facts).toEqual([]);
});

it.each([
    ["as they tell it", "secret", ["ada"]],
    ["with one more who knows", "secret", ["ada", "ben"]],
    ["as no secret", "common", []],
])("takes a person's first fact, %s, for the one of the same text that old events tell", async (_, visibility, ids) => {
    const s = await server();
    const knowledge = [
        { pageId: "ada", fact: "The crown is fake", stance: "knows" as const, quote: "Paste!", knowers: ["ada"] },
    ];
    const revision = s.write({
        pages: [charPage("ada", "Ada"), charPage("ben", "Ben")],
        events: [{ ...event("old"), knowledge }],
    });
    const given = {
        fact: "The crown is fake",
        visibility,
        holders: ids.map((pageId) => ({ pageId, stance: "knows" })),
    };
    const { data } = await answer(await s.json(`${base}/edits`, { revision, edit: { kind: "factAdd", ...given } }));
    expect(data).toMatchObject({ ...given, provenance: ["old"], userCorrected: true });
    expect((await answer(await s.request(`${base}/facts`))).facts).toEqual([data]);
    expect(s.store.memory.readRecord(characterId, chatId, "events", "old")!.data.knowledge[0].factId).toBe(data.id);
});

it("finds facts by query text and pageId, remaps facts on page merge, and clears facts-only chats", async () => {
    const s = await server();
    const ada = charPage("ada", "Ada");
    const beth = charPage("beth", "Beth");
    const vault = { ...page("vault", "Locked steel"), title: "Iron Vault" };
    const f1: MemoryFact = {
        id: "f-vault",
        fact: "The vault key sits in the lantern",
        visibility: "secret",
        subjectPageId: "vault",
        holders: [{ pageId: "beth", stance: "knows" }],
        quote: "Hidden in the lantern.",
        provenance: [],
        sources: [],
        locked: false,
        updatedAt: 1,
    };
    const f2: MemoryFact = {
        id: "f-other",
        fact: "Ferry leaves at noon",
        visibility: "common",
        holders: [{ pageId: "ada", stance: "knows" }],
        quote: "At noon.",
        provenance: [],
        sources: [],
        locked: false,
        updatedAt: 2,
    };
    let revision = s.write({ pages: [ada, beth, vault], facts: [f1, f2] });

    const byText = await answer(await s.request(`${base}/find?${new URLSearchParams({ q: "lantern" })}`));
    expect(byText.hits).toEqual([
        {
            kind: "fact",
            id: "f-vault",
            fact: "The vault key sits in the lantern",
            visibility: "secret",
            subjectPageId: "vault",
            holders: [{ pageId: "beth", stance: "knows" }],
            excerpt: "The vault key sits in the lantern",
        },
    ]);

    const byPage = await answer(await s.request(`${base}/find?${new URLSearchParams({ page: "beth" })}`));
    expect(byPage.hits.map((hit: { kind: string; id: string }) => [hit.kind, hit.id])).toEqual([["fact", "f-vault"]]);

    const merged = await answer(
        await s.json(`${base}/page-tools`, { revision, tool: { kind: "merge", sourceId: "beth", targetId: "ada" } }),
    );
    revision = merged.revision;
    expect(s.store.memory.readRecord(characterId, chatId, "facts", "f-vault")?.data.holders).toEqual([
        { pageId: "ada", stance: "knows" },
    ]);

    // Clear a facts-only chat (no pages, events, threads, or runs remain once pages are purged/cleared).
    const clearedFirst = await answer(await s.json(`${base}/clear`, { revision }));
    expect(clearedFirst.cleared).toBe(true);
    const factsOnlyRev = s.write({ facts: [f2] });
    const clearedFactsOnly = await answer(await s.json(`${base}/clear`, { revision: factsOnlyRev }));
    expect(clearedFactsOnly.cleared).toBe(true);
    expect(s.store.memory.readContents(characterId, chatId)?.facts).toEqual([]);
});

it("lists fact flags without extracting text and survives malformed holders", async () => {
    const s = await server();
    const ada = charPage("ada", "Ada");
    const common: MemoryFact = {
        id: "f-common",
        fact: "Harbor opens at dawn",
        visibility: "common",
        holders: [{ pageId: "ada", stance: "knows" }],
        quote: "",
        provenance: [],
        sources: [],
        locked: false,
        updatedAt: 1,
    };
    const misbelief: MemoryFact = {
        ...common,
        id: "f-believes",
        fact: "Bridge is closed",
        holders: [{ pageId: "ada", stance: "believes" }],
        updatedAt: 2,
    };
    const suppressed: MemoryFact = {
        ...common,
        id: "f-suppressed",
        fact: "Old rumor",
        visibility: "secret",
        suppressed: true,
        updatedAt: 3,
    };
    const badHolders: MemoryFact = {
        ...common,
        id: "f-corrupt",
        fact: "Corrupt holders",
        updatedAt: 4,
    };
    s.write({ pages: [ada], facts: [common, misbelief, suppressed, badHolders] });
    const db = new DatabaseSync(path.join(s.savePath, "data", "resources.sqlite"));
    try {
        db.prepare("UPDATE memory_facts SET data = ? WHERE id = ?").run(
            '{"id":"f-corrupt","holders":"not-array"}',
            "f-corrupt",
        );
    } finally {
        db.close();
    }

    const observed = observeMemoryRows(["facts"]);
    try {
        const contents = await answer(await s.request(base));
        expect(observed.metadata.facts).toBe(4);
        expect([...observed.statements.keys()].join(" ")).not.toContain("'$.fact'");
        expect(contents.facts).toEqual([
            { id: "f-common", visibility: "common" },
            { id: "f-believes", visibility: "common", believes: true },
            { id: "f-suppressed", visibility: "secret", suppressed: true },
            { id: "f-corrupt", visibility: "common" },
        ]);
    } finally {
        observed.restore();
    }
});
