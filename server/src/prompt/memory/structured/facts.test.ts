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
import type { MemoryEventWrite } from "../../../data/memoryStore.ts";
import { createVectorCache } from "../../../data/vectorCache.ts";
import { memoryRecords } from "../../../tests/memoryFixtures.ts";
import { createEmbeddings } from "../../embeddings.ts";
import type { MemoryHost } from "../host.ts";
import { buildMemoryCard } from "./card.ts";
import { applyEventFacts, factVectorText, flagUnsupportedFacts, promptFacts, remapFactsOnMerge } from "./facts.ts";
import type { ReadEntry } from "./lanes.ts";
import { retrieveLanes } from "./retrieve.ts";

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

describe("holderless common fact retrieval", () => {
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
                runSummarizer: unexpected,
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
            '[m:scene] scene | present: ada | fact: "Storm warnings sounded" | fact: "Offstage bridge fell"',
        );
        expect(text).not.toContain("Hidden place detail");
        expect(text).not.toContain("[m:offstageAuto]");
    });
});
