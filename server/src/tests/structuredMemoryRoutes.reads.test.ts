// @vitest-environment node
import { expect, it, vi } from "vitest";
import type { Message } from "../../../shared/database.ts";
import type { MemoryPage } from "../../../shared/structuredMemory.ts";
import { createKindRegistry, DEFAULT_RESOURCE_KINDS } from "../data/kinds.ts";
import * as tokenCounters from "../prompt/tokens.ts";
import {
    answer,
    base,
    bindChat,
    characterId,
    chatId,
    event,
    observeMemoryRows,
    page,
    run,
    server,
    setupStructuredMemoryRoutes,
} from "./structuredMemoryRoutesHarness.ts";

setupStructuredMemoryRoutes();

it("reads the bound settings once without unrelated collections for the writer warning", async () => {
    const s = await server();
    bindChat(s);
    const observed = observeMemoryRows(["resources"]);
    const contents = await answer(await s.request(base).finally(observed.restore));
    expect(contents.writerBlockingReason).toBeNull();
    // Five sections, seven collections, the prompt presets and the owner.
    expect.soft(observed.bodies.resources).toBeLessThanOrEqual(14);
    expect(
        observed.resourceKinds.filter((name) => ["presets", "modelPresets", "personas"].includes(name)).sort(),
    ).toEqual(["modelPresets", "personas", "presets"]);
    expect(observed.resourceKinds).not.toContain("loreBook");
});

it("skips writer settings when the meter and receipt read titles", async () => {
    const s = await server();
    bindChat(s);
    const revision = s.write({ pages: [page("p")] });
    const observed = observeMemoryRows(["resources"]);
    const contents = await answer(await s.request(`${base}?writer=omit`).finally(observed.restore));
    expect(contents).toMatchObject({ revision, pages: [{ id: "p", title: "Place p" }] });
    expect.soft(observed.bodies.resources).toBe(0);
    expect(contents).not.toHaveProperty("writerBlockingReason");
});

it("counts required pages from recent eligible texts without reading event rows", async () => {
    const lines: string[] = [];
    const create = tokenCounters.createTokenCounter;
    const created = vi.spyOn(tokenCounters, "createTokenCounter").mockImplementationOnce((options) => ({
        ...create(options),
        count: async (text) => {
            lines.push(text);
            return text.length;
        },
    }));
    const s = await server().finally(() => created.mockRestore());
    bindChat(s);
    const kind = createKindRegistry(DEFAULT_RESOURCE_KINDS).get("characters")!;
    const owner = s.store.get(kind, characterId)!;
    s.store.put(kind, characterId, { ...(owner.data as object), firstMessage: "Orin arrives." }, owner.revision);
    const actor: MemoryPage = {
        ...page("actor"),
        type: "character",
        contextMode: "always",
        sections: [],
        relationships: ["Bram", "Raina", "Hidden", "Orin"].map((name) => ({
            id: name,
            target: { kind: "name" as const, name },
            standing: "Friend",
            locked: false,
            updatedAt: 1,
            sources: [],
            provenance: [],
        })),
    };
    s.write({
        pages: [{ ...page("scene"), type: "scene", participants: ["actor"] }, actor],
        events: Array.from({ length: 10 }, (_, i) => event("e" + i)),
    });
    const append = (messages: Message[]) =>
        s.store.applyChanges({
            chats: [
                {
                    characterId,
                    chatId,
                    baseRevision: s.store.chatRevision(characterId, chatId),
                    ops: [{ op: "append", anchor: { end: true }, messages }],
                },
            ],
        });
    const budget = async () => {
        lines.length = 0;
        const result = await answer(await s.request(`${base}/records/pages/scene?sceneBudget=only`));
        expect(result.sceneBudget.tokens).toBeGreaterThan(0);
        return lines.join("\n");
    };
    expect(await budget()).toContain("Orin");
    append([
        ...Array.from({ length: 95 }, (_, i): Message => ({
            chatId: `m${i}`,
            role: "char",
            data: i === 86 ? "Bram" : i === 87 ? "Raina" : "A reply",
        })),
        { chatId: "disabled", role: "char", data: "Hidden", disabled: true },
        { chatId: "blank", role: "char", data: " \t " },
    ]);
    const observed = observeMemoryRows(["messages", "events", "resources"]);
    const line = await budget().finally(observed.restore);
    expect(line).toContain("Raina");
    expect(line).not.toMatch(/Bram|Hidden|Orin/);
    // The last eight eligible texts plus two skipped messages.
    expect.soft(observed.bodies.messages).toBeLessThanOrEqual(10);
    expect.soft(observed.bodies.events).toBe(0);
    expect.soft(observed.metadata.events).toBe(0);
    expect
        .soft(observed.resourceKinds.filter((name) => ["presets", "modelPresets", "personas"].includes(name)))
        .toHaveLength(3);
    append([{ chatId: "reset", role: "char", data: "Raina", disabled: "allBefore" }]);
    expect(await budget()).not.toMatch(/Bram|Hidden|Orin|Raina/);
});

it("lists only the linked pages and threads when checking page entry targets", async () => {
    const s = await server();
    const revision = s.write({
        pages: [{ ...page("actor"), type: "character" }, page("place")],
        threads: [{ id: "quest", title: "Investigate", state: "open", who: [] }],
        events: [event("arrival")],
        runs: [run("attempt")],
    });
    const observed = observeMemoryRows();
    const response = await s
        .json(`${base}/edits`, {
            revision,
            edit: {
                kind: "entryAdd",
                pageId: "actor",
                slot: "goals",
                label: "Visit",
                text: "Go to town",
                targetPageId: "place",
                targetThreadId: "quest",
            },
        })
        .finally(observed.restore);
    expect((await answer(response)).data.entries[0]).toMatchObject({ targetPageId: "place", targetThreadId: "quest" });
    expect(observed.metadata).toEqual({ pages: 2, threads: 1, events: 0, runs: 0 });
});

it("pages descending story windows by storage cursor and respects their limit", async () => {
    const s = await server();
    const revision = s.write({ events: [event("a"), event("b"), event("c")] });
    const route = `${base}/story?direction=desc&limit=2`;
    const first = await answer(await s.request(route));
    expect(first.events.map((row: { id: string }) => row.id)).toEqual(["c", "b"]);
    const next = await answer(
        await s.request(`${route}&cursor=${first.next}&revision=${encodeURIComponent(revision)}`),
    );
    expect(next).toMatchObject({ events: [{ id: "a" }], next: null });
    const selected = await answer(await s.request(`${route}&ids=a,c,b`));
    expect(selected).toMatchObject({ events: [{ id: "a" }, { id: "c" }], next: 2 });
    await answer(await s.request(`${base}/story?limit=0`), 400);
});

it("bounds story metadata for positional rounds and keeps window cursors in storage order", async () => {
    const s = await server({ routeLimits: { memoryPackageRoundBytes: 1 } });
    s.write({ events: Array.from({ length: 65 }, (_, i) => event(`e${i}`)) });
    const revision = s.write({ remove: { events: ["e0"] } });
    const route = `${base}/story?revision=${encodeURIComponent(revision)}`;
    const observed = observeMemoryRows(["events"]);
    const round = await answer(await s.request(`${route}&cursor=40`).finally(observed.restore));
    expect(round).toMatchObject({ revision, events: [{ id: "e41" }], next: 41 });
    expect(observed.bodies.events).toBe(1);
    expect(observed.metadata.events).toBeLessThanOrEqual(2);

    const first = await answer(await s.request(`${route}&limit=2`));
    const second = await answer(await s.request(`${route}&limit=2&cursor=${first.next}`));
    expect(first).toMatchObject({ revision, events: [{ id: "e1" }], next: 3 });
    expect(second).toMatchObject({ revision, events: [{ id: "e2" }], next: 4 });
});
