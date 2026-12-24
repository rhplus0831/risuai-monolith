// @vitest-environment node
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import {
    normalizeStructuredMemorySettings,
    STRUCTURED_MEMORY_LIMITS as LIMITS,
    type MemoryEvent,
    type MemoryFact,
    type MemoryKnowledge,
    type MemoryPage,
    type MemorySection,
} from "../../../../../shared/structuredMemory.ts";
import { createKindRegistry, DEFAULT_RESOURCE_KINDS } from "../../../data/kinds.ts";
import { messageSourceHash, type MemoryEventWrite } from "../../../data/memoryStore.ts";
import { createResourceStore } from "../../../data/resourceStore.ts";
import { createVectorCache } from "../../../data/vectorCache.ts";
import { memoryRecords, writeMemory } from "../../../tests/memoryFixtures.ts";
import { createEmbeddings } from "../../embeddings.ts";
import type { MemoryHost } from "../host.ts";
import { buildMemoryCard } from "./card.ts";
import {
    applyEventFacts,
    factVectorText,
    flagUnsupportedFacts,
    promptFacts,
    readFacts,
    remapFactsOnMerge,
    rewindFact,
} from "./facts.ts";
import type { ReadEntry } from "./lanes.ts";
import { inheritedRecords } from "./inherit.ts";
import { applyPageTool } from "./pages.ts";
import { reconcileMessageChanges } from "./reconcile.ts";
import { prepareRetrieval, recordVectorTexts, retrieveLanes } from "./retrieve.ts";
import { readMemoryRecords } from "./step.ts";

const baseFact = (id: string, fact: string, fields: Partial<MemoryFact> = {}): MemoryFact => ({
    id,
    fact,
    visibility: "common",
    holders: [],
    quote: fact,
    provenance: ["e0"],
    sources: [],
    locked: false,
    updatedAt: 1,
    ...fields,
});

const item = (pageId: string, fact: string, fields: Partial<MemoryKnowledge> = {}): MemoryKnowledge => ({
    pageId,
    fact,
    stance: "knows",
    quote: fact,
    ...fields,
});

const eventWrite = (
    id: string,
    knowledge: MemoryKnowledge[],
    sources: MemoryEvent["sources"] = [{ messageId: `m-${id}`, hash: `h-${id}`, index: 0 }],
): Pick<MemoryEventWrite, "id" | "knowledge" | "sources"> => ({
    id,
    knowledge,
    sources,
});

describe("applyEventFacts", () => {
    it("creates facts with inferred or explicit visibility, subject resolution, grade, and id fallback dedupe", () => {
        let nextSeq = 0;
        const result = applyEventFacts({
            facts: [],
            event: eventWrite("e1", [
                item("ada", "The tide turns at noon", { subjectPageId: "harbor" }),
                item("ada", "The vault is empty", {
                    factId: "missing-id",
                    knowers: ["ben"],
                    stance: "believes",
                    subjectPageId: "missing-page",
                    axes: { persistence: 3, change: 2, reach: 1 },
                }),
                item("missing-holder", "Ignored knowledge"),
            ]),
            livePages: new Set(["ada", "ben", "harbor"]),
            now: 100,
            newId: () => `f-${++nextSeq}`,
        });

        expect(result.warnings).toEqual([{ kind: "unknownFact", detail: "missing-id" }]);
        expect(result.facts).toHaveLength(2);
        expect(result.facts[0]).toEqual({
            id: "f-1",
            fact: "The tide turns at noon",
            visibility: "common",
            subjectPageId: "harbor",
            holders: [{ pageId: "ada", stance: "knows", sinceEventId: "e1" }],
            quote: "The tide turns at noon",
            provenance: ["e1"],
            sources: [{ messageId: "m-e1", hash: "h-e1", index: 0 }],
            locked: false,
            updatedAt: 100,
        });
        expect(result.facts[1]).toMatchObject({
            id: "f-2",
            fact: "The vault is empty",
            visibility: "secret",
            holders: [
                { pageId: "ada", stance: "believes", sinceEventId: "e1" },
                { pageId: "ben", stance: "knows", sinceEventId: "e1" },
            ],
            axes: { persistence: 3, change: 2, reach: 1 },
        });
        expect(result.facts[1].subjectPageId).toBeUndefined();
        expect(typeof result.facts[1].grade).toBe("number");
        expect(result.changed).toEqual(result.facts);
    });

    it("preserves secret visibility when omitted, upgrades believes to knows, and keeps suppressed facts suppressed on dedupe", () => {
        const existingSecret = baseFact("f-secret", "The cellar has a false wall", {
            visibility: "secret",
            holders: [{ pageId: "ada", stance: "believes", sinceEventId: "e0" }],
            unsupported: true,
        });
        const existingSuppressed = baseFact("f-sup", "Rumored treasure", {
            visibility: "secret",
            suppressed: true,
            holders: [{ pageId: "ada", stance: "knows", sinceEventId: "e0" }],
        });

        const updated = applyEventFacts({
            facts: [existingSecret, existingSuppressed],
            event: eventWrite("e2", [
                item("ada", "  THE CELLAR HAS A FALSE WALL  ", { stance: "knows", knowers: ["ben"] }),
                item("ben", "rumored treasure"),
            ]),
            livePages: new Set(["ada", "ben"]),
            now: 200,
            newId: () => "unused",
        });

        expect(updated.facts).toHaveLength(2);
        expect(updated.facts[0]).toMatchObject({
            id: "f-secret",
            visibility: "secret",
            holders: [
                { pageId: "ada", stance: "knows", sinceEventId: "e0" },
                { pageId: "ben", stance: "knows", sinceEventId: "e2" },
            ],
            provenance: ["e0", "e2"],
            updatedAt: 200,
        });
        expect(updated.facts[0].unsupported).toBeUndefined();
        expect(updated.facts[1]).toMatchObject({
            id: "f-sup",
            suppressed: true,
            visibility: "secret",
            holders: [
                { pageId: "ada", stance: "knows", sinceEventId: "e0" },
                { pageId: "ben", stance: "knows", sinceEventId: "e2" },
            ],
        });

        const revealed = applyEventFacts({
            facts: updated.facts,
            event: eventWrite("e3", [item("ada", "Changed wording", { factId: "f-secret", visibility: "common" })]),
            livePages: new Set(["ada", "ben"]),
            now: 300,
            newId: () => "unused",
        });
        expect(revealed.facts[0]).toMatchObject({
            id: "f-secret",
            fact: "Changed wording",
            visibility: "common",
            updatedAt: 300,
        });
    });

    it("skips locked facts with warnings, preserves userCorrected text/subject, and caps new facts at factsPerChat", () => {
        const locked = baseFact("f-locked", "Immutable truth", { locked: true });
        const corrected = baseFact("f-corr", "Curated phrasing", {
            userCorrected: true,
            subjectPageId: "harbor",
            holders: [{ pageId: "ada", stance: "knows", sinceEventId: "e0" }],
        });
        const filler = Array.from({ length: LIMITS.factsPerChat - 2 }, (_, index) =>
            baseFact(`f-fill-${index}`, `Filler fact ${index}`),
        );

        const result = applyEventFacts({
            facts: [locked, corrected, ...filler],
            event: eventWrite("e4", [
                item("ada", "Attempt overwrite", { factId: "f-locked" }),
                item("ben", "Rewritten phrasing", { factId: "f-corr", subjectPageId: "other" }),
                item("ada", "One fact too many"),
            ]),
            livePages: new Set(["ada", "ben", "harbor", "other"]),
            now: 400,
            newId: () => "overflow",
        });

        expect(result.warnings).toEqual([
            { kind: "lockedFact", detail: "f-locked" },
            { kind: "tooManyFacts", detail: String(LIMITS.factsPerChat) },
        ]);
        expect(result.facts).toHaveLength(LIMITS.factsPerChat);
        expect(result.facts[0]).toEqual(locked);
        expect(result.facts[1]).toMatchObject({
            id: "f-corr",
            fact: "Curated phrasing",
            subjectPageId: "harbor",
            holders: [
                { pageId: "ada", stance: "knows", sinceEventId: "e0" },
                { pageId: "ben", stance: "knows", sinceEventId: "e4" },
            ],
            provenance: ["e0", "e4"],
        });
    });
});

describe("promptFacts, flagUnsupportedFacts, and remapFactsOnMerge", () => {
    it("ranks on-stage secret facts before common and off-stage facts, excludes suppressed, and bounds count", () => {
        const list = [
            baseFact("f-off-common", "Off common", { visibility: "common", updatedAt: 100 }),
            baseFact("f-off-secret", "Off secret", { visibility: "secret", updatedAt: 100 }),
            baseFact("f-on-common", "On common", { visibility: "common", subjectPageId: "ada", updatedAt: 10 }),
            baseFact("f-on-secret", "On secret", {
                visibility: "secret",
                holders: [{ pageId: "ada", stance: "knows" }],
                updatedAt: 5,
            }),
            baseFact("f-sup", "Hidden", {
                visibility: "secret",
                subjectPageId: "ada",
                suppressed: true,
                updatedAt: 999,
            }),
        ];

        const ordered = promptFacts(list, new Set(["ada"]), 2);
        expect(ordered.listed.map(({ id }) => id)).toEqual(["f-on-secret", "f-on-common"]);
        expect(ordered.more).toBe(2);
    });

    it("flags only provenance-backed facts whose events are missing or retracted", () => {
        const events = [
            { id: "e-live", status: "active" as const },
            { id: "e-retracted", status: "retracted" as const },
        ];
        const manual = baseFact("f-manual", "Manual", { provenance: [] });
        const supported = baseFact("f-live", "Live", { provenance: ["e-retracted", "e-live"] });
        const orphaned = baseFact("f-orphan", "Orphaned", { provenance: ["e-retracted", "e-gone"] });
        const already = baseFact("f-already", "Already", { provenance: ["e-gone"], unsupported: true });

        expect(flagUnsupportedFacts([manual, supported, orphaned, already], events)).toEqual([
            { ...orphaned, unsupported: true },
        ]);
    });

    it("remaps subjects and merges duplicate holders along earliest provenance during page merge", () => {
        const facts = [
            baseFact("f-merge", "Shared secret", {
                subjectPageId: "src",
                provenance: ["e1", "e2"],
                holders: [
                    { pageId: "dst", stance: "believes", sinceEventId: "e2" },
                    { pageId: "src", stance: "knows", sinceEventId: "e1" },
                ],
                updatedAt: 10,
            }),
            baseFact("f-untouched", "Unrelated", { subjectPageId: "other" }),
        ];

        expect(remapFactsOnMerge(facts, "same", "same", 50)).toEqual([]);
        const remapped = remapFactsOnMerge(facts, "src", "dst", 50);
        expect(remapped).toEqual([
            {
                ...facts[0],
                subjectPageId: "dst",
                holders: [{ pageId: "dst", stance: "knows", sinceEventId: "e1" }],
                updatedAt: 50,
            },
        ]);
    });

    it("embeds no fact that no prompt can tell", () => {
        const pages = ["Ada", "Ben"].map((id): MemoryPage => ({
            ...memoryRecords([id], id).pages[0],
            type: "character",
            contextMode: id === "Ben" ? "never" : "auto",
            sections: [],
        }));
        const held = (id: string): Partial<MemoryFact> => ({ holders: [{ pageId: id, stance: "knows" }] });
        const facts = [
            baseFact("f1", "The gate is open"),
            baseFact("f2", "Cid left", { subjectPageId: "gone" }),
            baseFact("f3", "Ada limps", { ...held("Ben"), subjectPageId: "Ada" }),
            baseFact("f4", "The crown is fake", { ...held("Ada"), visibility: "secret" }),
            baseFact("h1", "Hidden by a person", { ...held("Ada"), suppressed: true }),
            baseFact("h2", "Secret of a hidden page", { ...held("Ben"), visibility: "secret" }),
            baseFact("h3", "Common on a hidden page", held("Ben")),
            baseFact("h4", "About a hidden page", { subjectPageId: "Ben" }),
            baseFact("h5", "Secret of nobody", { visibility: "secret" }),
        ];
        const warmed = recordVectorTexts({ events: [], pages, facts }, { events: false, pages: true });
        expect(warmed.pages.toSorted()).toEqual([
            "Ada — Ada limps",
            "Cid left",
            "The crown is fake",
            "The gate is open",
        ]);
    });

    it("formats vector text with or without subject title", () => {
        const titles = new Map([["harbor", "Harbor"]]);
        expect(factVectorText({ fact: "Gate locks at dusk", subjectPageId: "harbor" }, titles)).toBe(
            "Harbor — Gate locks at dusk",
        );
        expect(factVectorText({ fact: "Gate locks at dusk", subjectPageId: "missing" }, titles)).toBe(
            "Gate locks at dusk",
        );
    });
});

it.each(["branch", "delete", "rename"] as const)(
    "restores the private belief before a revelation on %s",
    async (action) => {
        const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
        const store = createResourceStore({ file: ":memory:", kinds });
        onTestFinished(() => store.close());
        store.onMessagesChanged((notice) => reconcileMessageChanges(store, notice));
        const messages = [
            { chatId: "first", role: "char" as const, data: "Ada suspects the crown is fake." },
            {
                chatId: "last",
                role: "char" as const,
                data: action === "delete" ? "Ada tells Ben." : "Everyone sees the proof.",
            },
        ];
        const cut = [
            messages[0],
            { chatId: "marker", role: "char" as const, data: "Branch", disabled: true, isComment: true },
        ];
        store.applyChanges({
            ops: [{ kind: kinds.get("characters")!, id: "c", baseRevision: null, data: { chaId: "c" } }],
            chats: ["source", "branch"].map((chatId) => ({
                characterId: "c",
                chatId,
                baseRevision: null,
                ops: [
                    {
                        op: "create",
                        chat: { name: chatId, note: "", localLore: [], message: chatId === "source" ? messages : cut },
                    },
                ],
            })),
        });
        const livePages = new Set(["Ada", "Ben"]);
        const pages = [...livePages].map((id): MemoryPage => ({
            ...memoryRecords([id], id).pages[0],
            type: "character",
            contextMode: "always",
            sections: [],
        }));
        const knowledge = [
            item("Ada", "The crown is fake", { stance: "believes", visibility: "secret", knowers: ["Ada"] }),
            action !== "delete"
                ? item("Ada", action === "rename" ? "The crown is a replica" : "", {
                      factId: "f",
                      visibility: "common",
                      subjectPageId: "Ben",
                      axes: { persistence: 1, change: 2, reach: 3 },
                  })
                : item("Ben", "", { factId: "f", visibility: "secret", knowers: ["Ben"] }),
        ];
        writeMemory(store, "c", "source", { pages });
        const read = (chatId = "source") => readMemoryRecords(store, "c", chatId);
        for (const [index, message] of messages.entries()) {
            const event = {
                ...memoryRecords(["e" + index]).events[0],
                sources: [{ messageId: message.chatId, index, hash: messageSourceHash(message) }],
                knowledge: [{ ...knowledge[index], quote: message.data }],
            };
            if (action === "rename" && index === 0) event.knowledge.push(item("Ben", "The gate is open"));
            let id = 0;
            const { changed } = applyEventFacts({
                event,
                facts: read().facts,
                livePages,
                now: index,
                newId: () => (id++ ? "gate" : "f"),
            });
            if (changed[1]) changed[1].suppressed = true;
            writeMemory(store, "c", "source", { events: [event], facts: changed });
        }
        const current = read().facts[0];
        expect(current.holders).toContainEqual(
            action !== "delete"
                ? { pageId: "Ada", stance: "knows", sinceEventId: "e0" }
                : { pageId: "Ben", stance: "knows", sinceEventId: "e1" },
        );
        writeMemory(store, "c", "source", {
            facts: [
                { ...current, id: "locked", locked: true, suppressed: true },
                { ...current, id: "edited", userCorrected: true, suppressed: true },
            ],
        });
        if (action !== "delete") {
            writeMemory(
                store,
                "c",
                "branch",
                inheritedRecords({
                    ...read(),
                    sourceMessages: messages,
                    messages: cut,
                    hashOf: messageSourceHash,
                }),
            );
        } else {
            store.applyChanges({
                ops: [],
                chats: [
                    {
                        characterId: "c",
                        chatId: "source",
                        baseRevision: store.chatRevision("c", "source"),
                        ops: [{ op: "remove", ids: ["last"], retract: true }],
                    },
                ],
            });
        }
        const records = read(action === "delete" ? "source" : "branch");
        const stage = [...livePages];
        const [fact] = promptFacts(records.facts, new Set(stage)).listed;
        expect.soft(fact.fact).toBe("The crown is fake");
        expect.soft(fact.holders).toEqual([{ pageId: "Ada", stance: "believes", sinceEventId: "e0" }]);
        expect.soft(fact.visibility).toBe("secret");
        expect.soft(fact.quote).toBe(messages[0].data);
        expect.soft(fact.subjectPageId).toBeUndefined();
        expect.soft(fact.axes).toBeUndefined();
        expect.soft(fact.grade).toBeUndefined();
        const protectedFacts = records.facts.filter(({ userCorrected, locked }) => userCorrected || locked);
        expect(protectedFacts).toHaveLength(2);
        for (const protectedFact of protectedFacts) {
            expect(protectedFact.holders).toEqual(current.holders);
            expect(protectedFact.visibility).toBe(current.visibility);
        }
        const settings = normalizeStructuredMemorySettings({});
        const { required } = await prepareRetrieval({
            ...records,
            stage,
            settings,
            targets: settings.laneTargets,
            entries: [],
            window: { start: 0, dropped: new Set() },
        });
        expect(required.items.map(({ line }) => line)).toEqual([
            '[m:Ada] Ada | believes: "The crown is fake" (private to Ada)',
            '[m:Ben] Ben | does not know: "The crown is fake"',
        ]);
    },
);

describe("knowledge recorded before a chat kept a fact list", () => {
    /** Ada, Ben and Cid with one event per list of `knowledge`, in stored order, as a send reads the chat. */
    const oldChat = (knowledge: MemoryKnowledge[][], fields: Partial<MemoryEventWrite>[] = []) => {
        const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
        const store = createResourceStore({ file: ":memory:", kinds });
        onTestFinished(() => store.close());
        store.applyChanges({
            ops: [{ kind: kinds.get("characters")!, id: "c", baseRevision: null, data: { chaId: "c" } }],
            chats: [
                {
                    characterId: "c",
                    chatId: "k",
                    baseRevision: null,
                    ops: [{ op: "create", chat: { name: "k", note: "", localLore: [], message: [] } }],
                },
            ],
        });
        const revision = writeMemory(store, "c", "k", {
            pages: ["Ada", "Ben", "Cid"].map((id): MemoryPage => ({
                ...memoryRecords([id], id).pages[0],
                type: "character",
                contextMode: "always",
                sections: [],
            })),
            events: knowledge.map((items, index) => ({
                ...memoryRecords([`e${index}`]).events[0],
                sources: [{ messageId: `m${index}`, index, hash: `h${index}` }],
                knowledge: items,
                ...fields[index],
            })),
        });
        return { store, revision, records: readMemoryRecords(store, "c", "k") };
    };
    const lines = async (records: ReturnType<typeof readMemoryRecords>) => {
        const settings = normalizeStructuredMemorySettings({});
        const { required } = await prepareRetrieval({
            ...records,
            stage: ["Ada", "Ben"],
            settings,
            targets: settings.laneTargets,
            entries: [],
            window: { start: 0, dropped: new Set() },
        });
        return required.items.map(({ line }) => line);
    };

    it("tells who knows a secret and who does not, from the events alone and without a write", async () => {
        const { store, revision, records } = oldChat([[item("Ada", "The crown is fake", { knowers: ["Ada"] })]]);
        expect(await lines(records)).toEqual([
            '[m:Ada] Ada | knows: "The crown is fake" (private to Ada)',
            '[m:Ben] Ben | does not know: "The crown is fake"',
        ]);
        expect(readMemoryRecords(store, "c", "k").facts).toEqual(records.facts);
        expect(store.memory.readContents("c", "k")).toMatchObject({ revision, facts: [] });
    });

    it("applies the events in transcript order and lets one open telling end a secret", () => {
        // Stored newest first, as filling a gap leaves them.
        const { records } = oldChat(
            [
                [item("Ada", "the crown  is fake", { knowers: ["Ada", "Ben"] }), item("Cid", "The gate has a key")],
                [
                    item("Ada", "The crown is fake", { stance: "believes", knowers: ["Ada"] }),
                    item("Ada", "The gate has a key", { knowers: [] }),
                ],
            ],
            [1, 0].map((index) => ({ sources: [{ messageId: `m${index}`, index, hash: "h" }] })),
        );
        expect(records.facts).toMatchObject([
            {
                fact: "the crown  is fake",
                visibility: "secret",
                holders: [
                    { pageId: "Ada", stance: "knows", sinceEventId: "e1" },
                    { pageId: "Ben", stance: "knows", sinceEventId: "e0" },
                ],
                provenance: ["e1", "e0"],
            },
            { fact: "The gate has a key", visibility: "common", holders: [{ pageId: "Ada" }, { pageId: "Cid" }] },
        ]);
    });

    it.each([{ factId: "f" }, { visibility: "common" as const }, { subjectPageId: "Ben" }])(
        "gives nothing back to a chat whose facts a person deleted, which %j in any event tells",
        (fields) => {
            const told = [item("Ada", "The crown is fake", { knowers: ["Ada"] })];
            expect(oldChat([told, []]).records.facts).toHaveLength(1);
            const later = item("Ada", "The gate has a key", fields);
            expect(oldChat([told, [later]], [{}, { status: "retracted" }]).records.facts).toEqual([]);
        },
    );

    it("reads no event that is retracted, stale or hidden", () => {
        const told = [item("Ada", "The crown is fake", { knowers: ["Ada"] })];
        const fields = [{ status: "retracted" as const }, { status: "stale" as const }, { suppressed: true }];
        expect(oldChat([told, told, told], fields).records.facts).toEqual([]);
    });

    it("fills at most half of the list, with the secrets and the newest facts", () => {
        const half = LIMITS.factsPerChat / 2;
        const told = (index: number) => item("Ada", `Fact ${index}`, index === 0 ? { knowers: ["Ada"] } : {});
        const { records } = oldChat(Array.from({ length: half + 2 }, (_, index) => [told(index)]));
        expect(records.facts.map(({ fact }) => fact)).toEqual([
            "Fact 0",
            ...Array.from({ length: half - 1 }, (_, index) => `Fact ${half + 1 - index}`),
        ]);
    });

    it("reads past a damaged event and an item without its quote", () => {
        const damaged = null as unknown as MemoryKnowledge;
        const bare = { ...item("Ada", "The crown is fake"), quote: undefined } as unknown as MemoryKnowledge;
        expect(oldChat([[damaged], [bare], [bare]]).records.facts).toMatchObject([
            { fact: "The crown is fake", quote: "", provenance: ["e1", "e2"] },
        ]);
    });

    it("learns from a page gone for good who else knows a secret and what never was one", () => {
        const { store } = oldChat([
            [
                item("Ada", "The crown is fake", { knowers: ["Ada", "Ben"] }),
                item("Ada", "The gate is open"),
                item("Ada", "The well is dry", { knowers: ["Ada"] }),
            ],
            [
                item("Cid", "The crown is fake", { knowers: ["Cid"] }),
                item("Cid", "The gate is open", { knowers: ["Cid"] }),
            ],
        ]);
        writeMemory(store, "c", "k", { remove: { pages: ["Ada"] } });
        const { facts } = readMemoryRecords(store, "c", "k");
        expect(
            facts.map(({ fact, visibility, holders }) => [fact, visibility, holders.map(({ pageId }) => pageId)]),
        ).toEqual([
            ["The crown is fake", "secret", ["Ben", "Cid"]],
            ["The gate is open", "common", ["Cid"]],
        ]);
    });

    it("keeps what a character in the trash knows, untold until the page is back", async () => {
        const { store, records } = oldChat([[item("Ada", "The crown is fake", { knowers: ["Ada"] })]]);
        const ada = records.pages.find(({ id }) => id === "Ada")!;
        writeMemory(store, "c", "k", { pages: [{ ...ada, trashedAt: 1 }] });
        const trashed = readMemoryRecords(store, "c", "k");
        expect(trashed.facts).toEqual(records.facts);
        expect(await lines(trashed)).toEqual([]);
        // What the first stored fact stores of them.
        const contents = store.memory.readContents("c", "k")!;
        expect(readFacts(store.memory, { chaId: "c", chatId: "k" }, contents).facts).toEqual(records.facts);
    });
});

it("keeps a fully unsupported common fact on its holder instead of assigning it to the scene", () => {
    const fact = baseFact("f", "A false crown", { holders: [{ pageId: "Ada", stance: "knows", sinceEventId: "e0" }] });
    expect(rewindFact(fact, new Set(["e0"]), () => undefined, new Set(["Ada"]))).toEqual(fact);
});

it("does not promote a secret when the only remaining grant omitted visibility", () => {
    const fact = baseFact("f", "A false crown", {
        visibility: "secret",
        holders: [
            { pageId: "Ada", stance: "believes", sinceEventId: "e0" },
            { pageId: "Ben", stance: "knows", sinceEventId: "e1" },
        ],
        provenance: ["e0", "e1"],
    });
    const survivor = {
        ...memoryRecords(["e1"]).events[0],
        knowledge: [item("Ben", "", { factId: "f", quote: "I saw it." })],
    };
    const result = rewindFact(
        fact,
        new Set(["e0"]),
        (id) => (id === "e1" ? survivor : undefined),
        new Set(["Ada", "Ben"]),
    );
    expect(result.visibility).toBe("secret");
    expect(result.holders).toEqual([{ pageId: "Ben", stance: "knows", sinceEventId: "e1" }]);
});

it("identifies a renamed fact among same-holder creations by saved id and avoids guessing on older events", () => {
    const livePages = new Set(["Ada"]);
    const first = {
        ...memoryRecords(["e0"]).events[0],
        knowledge: [
            item("Ada", "The crown may be fake", { stance: "believes", visibility: "secret" }),
            item("Ada", "The gate is open"),
        ],
    };
    let seq = 0;
    const newId = () => "fact-" + ++seq;
    const created = applyEventFacts({ facts: [], event: first, livePages, now: 1, newId });
    const update = eventWrite("e1", [
        item("Ada", "The crown is a replica", { factId: "fact-1", visibility: "common" }),
    ]);
    const [current] = applyEventFacts({ facts: created.facts, event: update, livePages, now: 2, newId }).changed;
    const rewind = (knowledge: MemoryKnowledge[]) =>
        rewindFact(
            current,
            new Set(["e1"]),
            (id) => (id === first.id ? { ...first, knowledge } : undefined),
            livePages,
        );
    expect(rewind(created.knowledge)).toEqual({
        ...created.facts[0],
        updatedAt: 2,
        provenance: current.provenance,
        sources: current.sources,
    });
    expect(rewind(first.knowledge)).toEqual(current);
});

it.each(["merged", "bounded", "unrelated", "trashed"] as const)(
    "replays a still-supported acquisition after %s history changes",
    (mode) => {
        const pages = ["Ada", "Alice", "Ben"].map((id): MemoryPage => ({
            ...memoryRecords([id], id).pages[0],
            type: "character",
            sections: [],
        }));
        const messages = Array.from({ length: mode === "bounded" ? LIMITS.sectionEvidence + 1 : 2 }, (_, i) => ({
            chatId: "m" + i,
            role: "char" as const,
            data: "Observation " + i,
        }));
        let facts: MemoryFact[] = [];
        const events = messages.map((message, index): MemoryEvent => {
            const event = {
                ...memoryRecords(["e" + index]).events[0],
                createdRevision: index + 1,
                sources: [{ messageId: message.chatId, index, hash: messageSourceHash(message) }],
                knowledge: [
                    index === 0
                        ? item("Ada", "The crown is fake", {
                              quote: message.data,
                              stance: "believes",
                              visibility: "secret",
                              knowers:
                                  mode === "merged" ? ["Ada", "Alice"] : mode === "trashed" ? ["Ada", "Ben"] : ["Ada"],
                          })
                        : item("Ben", mode === "trashed" ? "Later wording" : "", {
                              factId: "f",
                              quote: message.data,
                              visibility: "common",
                          }),
                ],
            };
            const written = applyEventFacts({
                facts,
                event,
                livePages: new Set(pages.map((p) => p.id)),
                now: index,
                newId: () => "f",
            });
            facts = written.facts;
            return { ...event, knowledge: written.knowledge };
        });
        const changes = applyPageTool(
            {
                page: (id) => pages.find((p) => p.id === id),
                pages: () => pages,
                events: () => events,
                threads: () => [],
                facts: () => facts,
            },
            { kind: "merge", sourceId: "Alice", targetId: "Ada" },
            { now: 100, newId: () => "merge" },
        ).changes;
        const inherit = (end: number) =>
            inheritedRecords({
                pages: pages.filter((p) => p.id !== "Alice" && (mode !== "trashed" || p.id !== "Ada")),
                threads: [],
                events: events.map((event) => ({ ...event, ...changes.events?.find((e) => e.id === event.id) })),
                facts: changes.facts ?? facts,
                sourceMessages: messages,
                messages: messages.slice(0, end),
                hashOf: messageSourceHash,
            }).facts;
        expect(inherit(0)).toEqual([]);
        expect(inherit(1)).toMatchObject([
            {
                fact: "The crown is fake",
                provenance: ["e0"],
                sources: events[0].sources,
                visibility: "secret",
                quote: messages[0].data,
                holders:
                    mode === "trashed"
                        ? expect.arrayContaining([{ pageId: "Ben", stance: "knows", sinceEventId: "e0" }])
                        : [{ pageId: "Ada", stance: mode === "merged" ? "knows" : "believes", sinceEventId: "e0" }],
            },
        ]);
    },
);

describe("common fact retrieval", () => {
    const section = (heading: string, body: string): MemorySection => ({
        heading,
        body,
        updatedAt: 1,
        provenance: [],
        sources: [],
        locked: false,
    });
    const page = (id: string, fields: Partial<MemoryPage> = {}): MemoryPage => ({
        ...memoryRecords([id], id).pages[0],
        sections: [section("currentState", `${id} state`)],
        ...fields,
    });
    const entry = (messageId: string, text = messageId, role: ReadEntry["role"] = "char"): ReadEntry => ({
        messageId,
        role,
        text,
    });
    const retrievalHost = () => {
        const dir = mkdtempSync(path.join(os.tmpdir(), "structured-facts-"));
        const cache = createVectorCache({ file: path.join(dir, "vectors.sqlite"), now: () => 1000 });
        onTestFinished(() => {
            cache.close();
            rmSync(dir, { recursive: true, force: true });
        });
        const db = {
            hypaModel: "custom",
            hypaCustomSettings: { url: "https://embed.test/v1/", key: "k", model: "m" },
            voyageApiKey: "",
        } as MemoryHost["db"];
        const unexpected = async (): Promise<never> => {
            throw new Error("Unexpected worker call");
        };
        const embeddings = createEmbeddings({
            cache,
            transformers: {
                runEmbedding: unexpected,
                runImageCaption: unexpected,
                runTextGeneration: unexpected,
                dispose: async () => {},
            },
            fetchImpl: async (_url, init) => {
                const body = JSON.parse(String(init?.body)) as { input: string | string[] };
                const texts = Array.isArray(body.input) ? body.input : [body.input];
                return new Response(
                    JSON.stringify({
                        data: texts.map((text) => ({ embedding: text === "Unmatched query" ? [1, 0] : [0, 1] })),
                    }),
                );
            },
        }).forJob({ db, signal: new AbortController().signal, supaMemoryKey: "secret" });
        const h: Pick<MemoryHost, "db" | "embeddings" | "fence"> = { db, embeddings, fence: () => {} };
        return h;
    };

    it("keeps a common fact on its offstage subject's required page when the subject is also a holder", async () => {
        const settings = normalizeStructuredMemorySettings({});
        const holders: MemoryFact["holders"] = [{ pageId: "ada", stance: "knows" }];
        const result = await retrieveLanes(retrievalHost(), {
            stage: [],
            targets: settings.laneTargets,
            settings,
            pages: [page("ada", { type: "character", contextMode: "always" })],
            events: [],
            threads: [],
            facts: [
                baseFact("mayor", "Ada is mayor", { subjectPageId: "ada", holders }),
                baseFact("bridge", "The bridge is closed", { holders }),
                baseFact("alias", "Ada has an alias", { subjectPageId: "ada", holders, visibility: "secret" }),
            ],
            entries: [entry("query", "Where is Ada?", "user")],
            window: { start: 0, dropped: new Set() },
        });
        const card = await buildMemoryCard({ tokenizeChat: async () => 1 }, { maximum: 10000, lanes: result.lanes });
        if (card.type !== "card") throw new Error("Expected memory card");
        const text = card.stable + card.volatile;
        expect(text).toContain('[m:ada] ada | currentState: ada state | fact: "Ada is mayor"');
        expect(text).not.toMatch(/The bridge is closed|Ada has an alias/);
    });

    it("renders holderless common facts on visible subject pages and falls back to scene otherwise", async () => {
        const result = await retrieveLanes(retrievalHost(), {
            stage: ["ada"],
            targets: { flow: 0, pages: 1000, events: 0, evidence: 0, threads: 0 },
            settings: normalizeStructuredMemorySettings({
                flowEvents: 0,
                laneTargets: { flow: 0, pages: 1000, events: 0, evidence: 0, threads: 0 },
            }),
            pages: [
                page("scene", { type: "scene", contextMode: "always", participants: ["ada"], sections: [] }),
                page("ada", { type: "character" }),
                page("harbor", { type: "location", contextMode: "always" }),
                page("offstageAuto", { type: "location", contextMode: "auto" }),
                page("hiddenPlace", { type: "location", contextMode: "never" }),
            ],
            events: [],
            threads: [],
            facts: [
                baseFact("f-on-subject", "Harbor bridge is out", { subjectPageId: "harbor" }),
                baseFact("f-off-subject", "Offstage bridge fell", { subjectPageId: "offstageAuto" }),
                baseFact("f-global", "Storm warnings sounded"),
                baseFact("f-hidden-subject", "Hidden place detail", { subjectPageId: "hiddenPlace" }),
            ],
            entries: [entry("query", "Unmatched query", "user")],
            window: { start: 0, dropped: new Set() },
        });

        const card = await buildMemoryCard(
            { tokenizeChat: async () => 1 },
            { maximum: 10000, lanes: result.lanes, storyDate: result.storyDate },
        );
        if (card.type !== "card") throw new Error("Expected memory card");
        const text = card.stable + card.volatile;
        expect(text).toContain('[m:harbor] harbor | currentState: harbor state | fact: "Harbor bridge is out"');
        expect(text).toContain(
            '[m:scene] scene | present: ada | fact: "Offstage bridge fell" | fact: "Storm warnings sounded"',
        );
        expect(text).not.toContain("Hidden place detail");
        expect(text).not.toContain("[m:offstageAuto]");
    });
});
