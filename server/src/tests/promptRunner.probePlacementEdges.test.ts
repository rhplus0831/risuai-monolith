// @vitest-environment node
import { expect, it, onTestFinished, vi } from "vitest";
import { bodies, job, runnerTokens } from "./promptRunnerHarness.ts";
import { edit, editLore, lore, page, record, seed, send, setupProbe, tool } from "./promptRunner.probePlacementKit.ts";

setupProbe();
const LORE = [lore("harbor", "HARBOR_v1"), lore("cloud", "CLOUD_v1", "rain"), lore("hail", "HAIL_v1", "hail")];
const MEMORY = { memoryEnabled: true, memoryMode: "structuredMemory" };
const entry = async (id: string, pageId: string, slot: string, label: string, text: string) =>
    (await edit(id, { kind: "entryAdd", pageId, slot, label, text })).entries.at(-1).id as string;
const mode = (id: string, pageId: string, contextMode: string) => edit(id, { kind: "page", pageId, contextMode });
const state = (id: string, title = "Ada") => page(id, "character", title, "currentState", `${title}_state`);
const note = (id: string) => page(id, "note", "Almanac", "tides", "NOTE_v1");
const fact = async (id: string, text: string, subjectPageId?: string) =>
    (await edit(id, { kind: "factAdd", fact: text, visibility: "common", subjectPageId, holders: [] })).id as string;

type Step = (id: string, ids: Record<string, string>) => Promise<unknown>;
it("records the rule moving between the front and the section, and other edges", async () => {
    const cases: Record<string, Step[]> = {
        "state, then a note added": [async (id, m) => (m.ada = await state(id)), note],
        "state and note, then the note trashed": [
            async (id, m) => {
                m.ada = await state(id);
                m.note = await note(id);
            },
            (id, m) => tool(id, { kind: "trash", pageId: m.note }),
            (id, m) => tool(id, { kind: "untrash", pageId: m.note }),
        ],
        "Ada with identity and state beside Cole, then Ada never": [
            async (id, m) => {
                m.cole = await state(id, "Cole");
                m.ada = await state(id);
                await edit(id, { kind: "sectionAdd", pageId: m.ada, heading: "identity", body: "ADA_identity" });
            },
            (id, m) => mode(id, m.ada, "never"),
        ],
        "lore, state in update 1, then a note added": [async () => {}, (id) => state(id), (id) => note(id)],
        "only page set to never": [async (id, m) => (m.ada = await state(id)), (id, m) => mode(id, m.ada, "never")],
        "Ada renamed, then an entry added": [
            async (id, m) => (m.ada = await state(id)),
            (id, m) => tool(id, { kind: "rename", pageId: m.ada, title: "Adele" }),
            (id, m) => entry(id, m.ada, "goals", "Boat", "GOAL_v1"),
            (id) => editLore(id, (all) => all.filter((e) => e.id !== "cloud")),
        ],
        "fact subject moved to another page": [
            async (id, m) => {
                m.ada = await state(id);
                m.cole = await state(id, "Cole");
                m.fact = await fact(id, "FACT_v1", m.ada);
            },
            (id, m) => edit(id, { kind: "factEdit", factId: m.fact, subjectPageId: m.cole }),
            (id, m) =>
                edit(id, {
                    kind: "factEdit",
                    factId: m.fact,
                    visibility: "secret",
                    holders: [{ pageId: m.cole, stance: "knows" }],
                }),
        ],
        "twelve entries and ten facts": [
            async (id, m) => {
                m.ada = await state(id);
                for (let n = 1; n <= 12; n++) await entry(id, m.ada, "goals", `G${n}`, `GOAL_${n}_`);
                for (let n = 1; n <= 10; n++) await fact(id, `FACT_${n}_`, m.ada);
            },
        ],
    };
    for (const [name, steps] of Object.entries(cases)) {
        const id = await seed(LORE, MEMORY);
        const ids: Record<string, string> = {};
        for (const [index, step] of steps.entries()) {
            await step(id, ids);
            await send("edges", `${name}: ${index}`, id, "rain");
        }
        await send("edges", `${name}: one more send`, id, "rain");
    }
});

it("records a name-only relationship, mentioned and not", async () => {
    const id = await seed(LORE, MEMORY);
    const ada = await state(id);
    await edit(id, { kind: "relationshipAdd", pageId: ada, target: { kind: "name", name: "Dora" }, standing: "REL_name" });
    await send("edges", "name-only relationship, name not in the chat", id, "rain");
    await send("edges", "name-only relationship, name in the message", id, "rain Dora");
});

it("records a required page over the memory limit", async () => {
    const id = await seed(LORE, MEMORY);
    for (let n = 1; n <= 5; n++) await page(id, "character", `Ada${n}`, "currentState", "tide ".repeat(380));
    const { terminal } = await job("send", id, { input: "rain" });
    record("edges-limit", { terminal, requests: bodies.length });
});

it("compares the report with the body when a token is a character", async () => {
    const length = async (text: string) => text.length;
    for (const name of ["count", "countLocal"] as const) {
        const spy = vi.spyOn(runnerTokens, name).mockImplementation(length);
        onTestFinished(() => spy.mockRestore());
    }
    const id = await seed(LORE, MEMORY);
    const ada = await state(id);
    const goal = await entry(id, ada, "goals", "Pier", "GOAL_v1");
    const compare = async (label: string, input: string) => {
        const { context } = await send("edges-tokens", label, id, input);
        const s = context!.dynamicSection!;
        const all = (bodies.at(-1).messages as { content: string }[]).map(({ content }) => content);
        const sum = (texts: string[]) => texts.reduce((total, text) => total + text.length, 0);
        const point = all.findIndex((text) => text.startsWith("Current point"));
        const section = all.slice(1, point);
        const updates = section.filter((text) => /<Update \d+>/.test(text));
        const loreBase = section.filter((text) => text.startsWith("<Active Lorebook"));
        record("q5-compare", {
            label,
            report: s,
            body: { base: sum(section.filter((t) => !updates.includes(t))), updates: sum(updates), loreBase: sum(loreBase) },
            updates,
        });
    };
    await compare("base", "rain");
    await edit(id, { kind: "entryEdit", pageId: ada, entryId: goal, text: "GOAL_version_2" });
    await compare("memory update", "rain");
    await compare("lore update", "hail");
    await editLore(id, (all) => all.map((e) => (e.id === "cloud" ? { ...e, content: "CLOUD_version_2" } : e)));
    await edit(id, { kind: "entryEdit", pageId: ada, entryId: goal, text: "GOAL_v3" });
    await compare("update of both owners", "rain");
    await compare("quiet", "quiet");
    await edit(id, { kind: "entryDelete", pageId: ada, entryId: goal });
    await compare("rebuild", "rain");
    expect(bodies.length).toBe(6);
});
