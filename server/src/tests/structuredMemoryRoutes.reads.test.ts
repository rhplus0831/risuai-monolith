// @vitest-environment node
import { expect, it } from "vitest";
import type { Message } from "../../../shared/database.ts";
import type { MemoryPage } from "../../../shared/structuredMemory.ts";
import { createKindRegistry, DEFAULT_RESOURCE_KINDS } from "../data/kinds.ts";
import {
    answer,
    base,
    bindChat,
    characterId,
    chatId,
    event,
    page,
    run,
    server,
    setupStructuredMemoryRoutes,
} from "./structuredMemoryRoutesHarness.ts";

setupStructuredMemoryRoutes();

it("reports a clear writerBlockingReason for a bound chat", async () => {
    const s = await server();
    bindChat(s);
    const contents = await answer(await s.request(base));
    expect(contents.writerBlockingReason).toBeNull();
});

it("omits writerBlockingReason when writer=omit is requested", async () => {
    const s = await server();
    bindChat(s);
    const revision = s.write({ pages: [page("p")] });
    const contents = await answer(await s.request(`${base}?writer=omit`));
    expect(contents).toMatchObject({ revision, pages: [{ id: "p", title: "Place p" }] });
    expect(contents).not.toHaveProperty("writerBlockingReason");
});

it("counts required pages from recent eligible texts and resets on allBefore", async () => {
    const s = await server();
    bindChat(s);
    const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
    const profiles = kinds.get("modelProfiles")!;
    const current = s.store.get(profiles, "main")!;
    s.store.put(
        profiles,
        "main",
        (current.data as object[]).map((profile) => ({ ...profile, modelId: "reverse_proxy", customTokenizer: "tik" })),
        current.revision,
    );
    const kind = kinds.get("characters")!;
    const owner = s.store.get(kind, characterId)!;
    s.store.put(kind, characterId, { ...(owner.data as object), firstMessage: "Orin arrives." }, owner.revision);
    const standings: Record<string, string> = {
        Orin: "Harbor ally from the greeting. ".repeat(8),
        Raina: "Recent courier on watch. ".repeat(16),
        Bram: "Old contact beyond the recent window. ".repeat(40),
        Hidden: "Disabled message contact. ".repeat(40),
    };
    const actor: MemoryPage = {
        ...page("actor"),
        type: "character",
        contextMode: "always",
        sections: [],
        relationships: ["Bram", "Raina", "Hidden", "Orin"].map((name) => ({
            id: name,
            target: { kind: "name" as const, name },
            standing: standings[name],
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
        const result = await answer(await s.request(`${base}/records/pages/scene?sceneBudget=only`));
        expect(result.sceneBudget.tokens).toBeGreaterThan(0);
        return result.sceneBudget as { tokens: number; requiredTokens: number; limit: number };
    };
    const withOrin = await budget();
    append([
        ...Array.from({ length: 95 }, (_, i): Message => ({
            chatId: `m${i}`,
            role: "char",
            data: i === 86 ? "Bram" : i === 87 ? "Raina" : "A reply",
        })),
        { chatId: "disabled", role: "char", data: "Hidden", disabled: true },
        { chatId: "blank", role: "char", data: " \t " },
    ]);
    const withRainaOnly = await budget();
    append([{ chatId: "reset", role: "char", data: "Raina", disabled: "allBefore" }]);
    const afterReset = await budget();

    expect(withOrin.requiredTokens).toBeGreaterThan(afterReset.requiredTokens);
    expect(withRainaOnly.requiredTokens).toBeGreaterThan(withOrin.requiredTokens);
    // Bram and Hidden each carry ~200+ tokens; excluding them keeps the budget close to Raina alone.
    expect(withRainaOnly.requiredTokens - afterReset.requiredTokens).toBeLessThan(150);

    // Who knows what counts as well, also where only an old event tells it.
    const quote = "The crown is fake";
    s.write({ events: [{ ...event("old"), knowledge: [{ pageId: "actor", fact: quote, stance: "knows", quote }] }] });
    expect((await budget()).requiredTokens).toBeGreaterThan(afterReset.requiredTokens);
});

it("validates and stores linked page and thread targets on entryAdd", async () => {
    const s = await server();
    const revision = s.write({
        pages: [{ ...page("actor"), type: "character" }, page("place")],
        threads: [{ id: "quest", title: "Investigate", state: "open", who: [] }],
        events: [event("arrival")],
        runs: [run("attempt")],
    });
    const response = await s.json(`${base}/edits`, {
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
    });
    expect((await answer(response)).data.entries[0]).toMatchObject({ targetPageId: "place", targetThreadId: "quest" });
});

it("resolves legacy relationship names by live pages' aliases, past pages whose stored aliases are malformed", async () => {
    const s = await server();
    const body = "- Skipper: Trusted\n- Ghost: Feared\n- Stranger: Unknown";
    s.write({
        pages: [
            {
                ...page("ada"),
                type: "character",
                sections: [{ ...page("ada").sections[0], heading: "relationships", body }],
            },
            { ...page("text-aliases"), aliases: "Stranger" as never },
            { ...page("no-aliases"), aliases: undefined as never },
            { ...page("ben"), type: "character", sections: [], aliases: [null, "Skipper"] as never },
            { ...page("trashed"), aliases: ["Ghost"], trashedAt: 1 },
        ],
    });
    const { standings } = await answer(await s.request(`${base}/relationship-standings`));
    expect(standings).toMatchObject([
        { from: "ada", standing: "Trusted", target: { kind: "page", pageId: "ben" } },
        { from: "ada", standing: "Feared", target: { kind: "name", name: "Ghost" } },
        { from: "ada", standing: "Unknown", target: { kind: "name", name: "Stranger" } },
    ]);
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

it("keeps story positional round cursors in storage order", async () => {
    const s = await server({ routeLimits: { memoryPackageRoundBytes: 1 } });
    s.write({ events: Array.from({ length: 65 }, (_, i) => event(`e${i}`)) });
    const revision = s.write({ remove: { events: ["e0"] } });
    const route = `${base}/story?revision=${encodeURIComponent(revision)}`;
    const round = await answer(await s.request(`${route}&cursor=40`));
    expect(round).toMatchObject({ revision, events: [{ id: "e41" }], next: 41 });

    const first = await answer(await s.request(`${route}&limit=2`));
    const second = await answer(await s.request(`${route}&limit=2&cursor=${first.next}`));
    expect(first).toMatchObject({ revision, events: [{ id: "e1" }], next: 3 });
    expect(second).toMatchObject({ revision, events: [{ id: "e2" }], next: 4 });
});
