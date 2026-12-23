// @vitest-environment node
import { it } from "vitest";
import { providerState } from "./promptRunnerHarness.ts";
import { chatMeta, editLore, lore, preview, record, run, sections, seed, send, setupProbe } from "./promptRunner.probePlacementKit.ts";

setupProbe();
const LORE = [lore("harbor", "HARBOR_v1"), lore("cloud", "CLOUD_v1", "rain"), lore("hail", "HAIL_v1", "hail")];

it("q1 records the lore card and section through edits", async () => {
    const f = "q1-lore";
    const id = await seed(LORE);
    const first = await send(f, "base: rain", id, "rain");
    record("q5-context", { label: "base", dynamicSection: first.context!.dynamicSection, lore: first.context!.lore });
    const second = await send(f, "update: rain and hail", id, "rain hail");
    record("q5-context", { label: "update", dynamicSection: second.context!.dynamicSection, lore: second.context!.lore });
    const set = (entry: string, fields: object) =>
        editLore(id, (all) => all.map((e) => (e.id === entry ? { ...e, ...fields } : e)));
    await set("cloud", { content: "CLOUD_v2" });
    const third = await send(f, "cloud edited, rain", id, "rain");
    record("q5-context", { label: "edited", dynamicSection: third.context!.dynamicSection, lore: third.context!.lore });
    await send(f, "no keyword", id, "quiet");
    await send(f, "rain back", id, "rain");
    await set("cloud", { comment: "renamed" });
    await send(f, "cloud comment renamed, rain", id, "rain");
    await set("hail", { content: "HAIL_v2" });
    await send(f, "hail edited while off, quiet", id, "quiet");
    await send(f, "hail on again", id, "hail");
    await editLore(id, (all) => all.filter((e) => e.id !== "cloud"));
    await send(f, "cloud deleted, quiet", id, "quiet");
    await send(f, "hail", id, "hail");
    await set("harbor", { content: "HARBOR_v2" });
    await send(f, "always entry edited, hail", id, "hail");
    await chatMeta(id, { loreOverrides: [{ entry: { ...LORE[2], content: "HAIL_v2" }, off: true }] });
    await send(f, "hail turned off for the chat, hail", id, "hail");
    await chatMeta(id, { loreOverrides: [] });
    await send(f, "hail back on, hail", id, "hail");
});

it("q1 records a prefix change with something superseded, and two always entries", async () => {
    const f = "q1-prefix";
    const id = await seed([...LORE, lore("pier", "PIER_v1")]);
    await send(f, "base: rain", id, "rain");
    await send(f, "quiet", id, "quiet");
    await editLore(id, (all) => all.map((e) => (e.id === "harbor" ? { ...e, content: "HARBOR_v2" } : e)));
    await send(f, "always entry edited while cloud is off", id, "quiet");
});

it("q1 records a delete while another keyword entry is active", async () => {
    const f = "q1-delete";
    const id = await seed(LORE);
    await send(f, "base: rain hail", id, "rain hail");
    await editLore(id, (all) => all.filter((e) => e.id !== "cloud"));
    await send(f, "cloud deleted, hail", id, "hail");
});

it("q2 records which message is scanned", async () => {
    const f = "q2-scan";
    for (const answer of ["Reply.", "hail"]) {
        for (const cleared of [false, true]) {
            for (const kind of ["continue", "reroll", "preview", "preview with input", "ooc preview", "next send"]) {
                const id = await seed(LORE, {
                    oocLog: { q: { id: "q", segment: "d", anchorMessageId: "u", question: "status?", time: 1000 } },
                });
                providerState.mode = { chunks: [answer], delayMs: 0 };
                const { reply } = await send("q2-setup", "rain", id, "rain");
                providerState.mode = { chunks: ["More."], delayMs: 0 };
                if (cleared) sections.clear();
                const label = `${kind}; reply ${answer}; ${cleared ? "section cleared" : "section kept"}`;
                if (kind === "continue") await run(f, label, id, "continue", {});
                else if (kind === "reroll") await run(f, label, id, "reroll", { rerollMessageId: reply.chatId });
                else if (kind === "preview") await preview(f, label, id);
                else if (kind === "preview with input") await preview(f, label, id, { input: "rain" });
                else if (kind === "ooc preview") await preview(f, label, id, { oocExchangeId: "q" });
                else await send(f, label, id, "quiet");
            }
        }
    }
});
