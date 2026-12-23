// @vitest-environment node
import { expect, it } from "vitest";
import type { MemoryPage } from "../../../shared/structuredMemory.ts";
import { memoryRecords, writeMemory } from "./memoryFixtures.ts";
import { runnerStore } from "./promptRunnerHarness.ts";
import { edit, lore, page, record, seed, send, setupProbe, tool } from "./promptRunner.probePlacementKit.ts";

setupProbe();
const LORE = [lore("harbor", "HARBOR_v1"), lore("cloud", "CLOUD_v1", "rain"), lore("hail", "HAIL_v1", "hail")];
const NO_FIXED = LORE.slice(1);
const MEMORY = { memoryEnabled: true, memoryMode: "structuredMemory" };
const entry = async (id: string, pageId: string, slot: string, label: string, text: string) =>
    (await edit(id, { kind: "entryAdd", pageId, slot, label, text })).entries.at(-1).id as string;
const relation = async (id: string, pageId: string, target: object, standing: string) =>
    (await edit(id, { kind: "relationshipAdd", pageId, target, standing })).relationships.at(-1).id as string;
/** The scene page has no person-facing creation, so it goes through the store. */
const scene = (id: string, participants: string[]) =>
    writeMemory(runnerStore, id, "k", {
        pages: [
            {
                ...memoryRecords(["scene"]).pages[0],
                type: "scene",
                title: "Quay scene",
                participants,
                sections: ["place", "time", "state"].map((heading) => ({
                    heading,
                    body: `SCENE_${heading}`,
                    provenance: [],
                    sources: [],
                    locked: false,
                    updatedAt: 1,
                })),
            } as MemoryPage,
        ],
    });

/** Everything about one always character, made through the routes. */
async function fullAda(id: string) {
    const ben = await page(id, "character", "Ben", "currentState", "BEN_state", "auto");
    const cole = await page(id, "character", "Cole", "currentState", "COLE_state");
    const ada = await page(id, "character", "Ada", "currentState", "ADA_state");
    await edit(id, { kind: "sectionAdd", pageId: ada, heading: "identity", body: "ADA_identity" });
    const ids = { ada, ben, cole } as Record<string, string>;
    for (const slot of ["condition", "abilities", "goals", "inventory", "openContinuity"])
        ids[slot] = await entry(id, ada, slot, `L${slot}`, `ADA_${slot}`);
    ids.toBen = await relation(id, ada, { kind: "page", pageId: ben }, "REL_auto_page");
    ids.toCole = await relation(id, ada, { kind: "page", pageId: cole }, "REL_always_page");
    ids.toName = await relation(id, ada, { kind: "name", name: "Dora" }, "REL_name_only");
    return ids;
}

it("q3 records where each part of the memory lands", async () => {
    const f = "q3-memory";
    const all = await seed(LORE, MEMORY);
    const ids = await fullAda(all);
    await page(all, "location", "Lighthouse", "overview", "LIGHT_overview").catch(async (error) => {
        record(f, { label: "location heading refused", messages: [[String(error).slice(0, 400)]] });
        await page(all, "note", "Lighthouse", "overview", "LIGHT_overview");
    });
    await page(all, "note", "Almanac", "tides", "NOTE_tides");
    await edit(all, { kind: "factAdd", fact: "FACT_about_ada", visibility: "common", subjectPageId: ids.ada, holders: [] });
    await edit(all, { kind: "factAdd", fact: "FACT_no_subject", visibility: "common", holders: [] });
    const first = await send(f, "all, no scene", all, "rain");
    record("q3-manifest", first.context!.memory);
    record("q5-context-memory", first.context!.dynamicSection);
    scene(all, [ids.ada, ids.ben]);
    await send(f, "all, scene added with Ada and Ben", all, "rain");
    const fresh = await seed(LORE, MEMORY);
    const again = await fullAda(fresh);
    scene(fresh, [again.ada, again.ben]);
    await edit(fresh, { kind: "factAdd", fact: "FACT_no_subject", visibility: "common", holders: [] });
    await send(f, "base with scene, fresh chat", fresh, "rain");

    const alone = await seed(LORE, MEMORY);
    scene(alone, []);
    await send(f, "scene alone, nobody present", alone, "rain");
});

it("q3 records the memory rule's place", async () => {
    const f = "q3-rule";
    const make = {
        "character dynamic only": (id: string) => page(id, "character", "Ada", "currentState", "ADA_state"),
        "character identity only": (id: string) => page(id, "character", "Ada", "identity", "ADA_identity"),
        "note only": (id: string) => page(id, "note", "Almanac", "tides", "NOTE_tides"),
        "both": async (id: string) => {
            await page(id, "note", "Almanac", "tides", "NOTE_tides");
            await page(id, "character", "Ada", "currentState", "ADA_state");
        },
        "goal only is impossible, so state and goal": async (id: string) => {
            const ada = await page(id, "character", "Ada", "currentState", "ADA_state");
            await entry(id, ada, "goals", "Pier", "ADA_goal");
        },
    };
    for (const [name, create] of Object.entries(make)) {
        for (const lores of ["with fixed lore", "keyword lore only"]) {
            const given = lores === "with fixed lore" ? LORE : NO_FIXED;
            const id = await seed(given, MEMORY);
            await create(id);
            await send(f, `base: ${name}; ${lores}`, id, "rain");
        }
        const later = await seed(LORE, MEMORY);
        await send(f, `lore only, before: ${name}`, later, "rain");
        await create(later);
        await send(f, `lore, then first memory: ${name}`, later, "rain");
        await send(f, `the send after: ${name}`, later, "rain hail");
    }
});

it("q4 records one memory action between two sends", async () => {
    type Ids = Record<string, string>;
    const actions: Record<string, ((id: string, ids: Ids) => Promise<unknown>)[]> = {
        "entry edited": [(id, { ada, goal }) => edit(id, { kind: "entryEdit", pageId: ada, entryId: goal, text: "GOAL_v2" })],
        "entry label edited": [
            (id, { ada, goal }) => edit(id, { kind: "entryEdit", pageId: ada, entryId: goal, label: "Tower" }),
        ],
        "entry added": [(id, { ada }) => entry(id, ada, "goals", "Boat", "GOAL2_v1")],
        "entry deleted": [(id, { ada, goal }) => edit(id, { kind: "entryDelete", pageId: ada, entryId: goal })],
        "entry edited then deleted": [
            (id, { ada, goal }) => edit(id, { kind: "entryEdit", pageId: ada, entryId: goal, text: "GOAL_v2" }),
            (id, { ada, goal }) => edit(id, { kind: "entryDelete", pageId: ada, entryId: goal }),
        ],
        "state edited": [
            (id, { ada }) => edit(id, { kind: "section", pageId: ada, heading: "currentState", body: "ADA_state_v2" }),
        ],
        "relationship edited, deleted": [
            (id, { ada, rel }) => edit(id, { kind: "relationshipEdit", pageId: ada, relationshipId: rel, standing: "REL_v2" }),
            (id, { ada, rel }) => edit(id, { kind: "relationshipDelete", pageId: ada, relationshipId: rel }),
        ],
        "fact hidden, shown": [
            (id, { fact }) => edit(id, { kind: "factSuppress", factId: fact, suppressed: true }),
            (id, { fact }) => edit(id, { kind: "factSuppress", factId: fact, suppressed: false }),
        ],
        "fact edited, deleted": [
            (id, { fact }) => edit(id, { kind: "factEdit", factId: fact, fact: "FACT_v2" }),
            (id, { fact }) => edit(id, { kind: "factDelete", factId: fact }),
        ],
        "page never, always again": [
            (id, { ada }) => edit(id, { kind: "page", pageId: ada, contextMode: "never" }),
            (id, { ada }) => edit(id, { kind: "page", pageId: ada, contextMode: "always" }),
        ],
        "relationship target never": [(id, { cole }) => edit(id, { kind: "page", pageId: cole, contextMode: "never" })],
        "page auto": [(id, { ada }) => edit(id, { kind: "page", pageId: ada, contextMode: "auto" })],
        "page renamed": [(id, { ada }) => tool(id, { kind: "rename", pageId: ada, title: "Adele" })],
        "relationship target renamed": [(id, { cole }) => tool(id, { kind: "rename", pageId: cole, title: "Colin" })],
        "page trashed, restored": [
            (id, { ada }) => tool(id, { kind: "trash", pageId: ada }),
            (id, { ada }) => tool(id, { kind: "untrash", pageId: ada }),
        ],
        "note edited": [
            (id, { note }) => edit(id, { kind: "section", pageId: note, heading: "tides", body: "NOTE_v2" }),
        ],
        "note never": [(id, { note }) => edit(id, { kind: "page", pageId: note, contextMode: "never" })],
        "identity edited": [
            (id, { cole }) => edit(id, { kind: "section", pageId: cole, heading: "identity", body: "COLE_identity_v2" }),
        ],
    };
    for (const [name, steps] of Object.entries(actions)) {
        const f = "q4-actions";
        const id = await seed(LORE, MEMORY);
        const ids: Ids = {};
        ids.cole = await page(id, "character", "Cole", "currentState", "COLE_state");
        ids.ada = await page(id, "character", "Ada", "currentState", "ADA_state");
        if (name.startsWith("note")) ids.note = await page(id, "note", "Almanac", "tides", "NOTE_v1");
        if (name.startsWith("identity"))
            await edit(id, { kind: "sectionAdd", pageId: ids.cole, heading: "identity", body: "COLE_identity" });
        ids.goal = await entry(id, ids.ada, "goals", "Pier", "GOAL_v1");
        ids.rel = await relation(id, ids.ada, { kind: "page", pageId: ids.cole }, "REL_v1");
        ids.fact = (
            await edit(id, { kind: "factAdd", fact: "FACT_v1", visibility: "common", subjectPageId: ids.ada, holders: [] })
        ).id;
        expect(ids.fact).toBeTruthy();
        const base = await send(f, `${name}: before`, id, "rain");
        if (name === "entry edited") record("q5-memory", { label: "base", dynamicSection: base.context!.dynamicSection });
        for (const [index, step] of steps.entries()) {
            await step(id, ids);
            const after = await send(f, `${name}: after ${index + 1}`, id, "rain");
            if (name === "entry edited")
                record("q5-memory", { label: "update", dynamicSection: after.context!.dynamicSection, messages: after.sent });
        }
        await send(f, `${name}: one more send`, id, "rain");
    }
});
