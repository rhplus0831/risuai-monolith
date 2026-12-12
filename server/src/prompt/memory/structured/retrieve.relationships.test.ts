// @vitest-environment node
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import {
    normalizeStructuredMemorySettings,
    type MemoryPage,
    type MemoryRelationship,
    type MemorySection,
} from "../../../../../shared/structuredMemory.ts";
import { createVectorCache } from "../../../data/vectorCache.ts";
import { memoryRecords } from "../../../tests/memoryFixtures.ts";
import { createEmbeddings } from "../../embeddings.ts";
import type { MemoryHost } from "../host.ts";
import type { ReadEntry } from "./lanes.ts";
import { recordVectorTexts, retrieveLanes } from "./retrieve.ts";

const entry = (messageId: string, text = messageId, role: ReadEntry["role"] = "char"): ReadEntry => ({
    messageId,
    role,
    text,
});

const section = (heading: string, body: string, updatedAt = 1): MemorySection => ({
    heading,
    body,
    updatedAt,
    provenance: [],
    sources: [],
    locked: false,
});

const rel = (
    id: string,
    target: MemoryRelationship["target"],
    standing: string,
    fields: Partial<MemoryRelationship> = {},
): MemoryRelationship => ({
    id,
    target,
    standing,
    locked: false,
    updatedAt: 10,
    provenance: [],
    sources: [],
    ...fields,
});

const page = (id: string, fields: Partial<MemoryPage> = {}): MemoryPage => ({
    ...memoryRecords([id], id).pages[0],
    type: "character",
    title: id,
    sections: [],
    ...fields,
});

const pageSettings = () =>
    normalizeStructuredMemorySettings({
        flowEvents: 0,
        laneTargets: { flow: 0, pages: 1000, events: 0, evidence: 0, threads: 0 },
    });

function unitHost(vector: (text: string) => number[] = () => [1, 0]): Pick<MemoryHost, "db" | "embeddings" | "fence"> {
    const dir = mkdtempSync(path.join(os.tmpdir(), "structured-rel-read-"));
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
    const unexpectedWorker = async (): Promise<never> => {
        throw new Error("Unexpected local model call");
    };
    const embeddings = createEmbeddings({
        cache,
        transformers: {
            runEmbedding: unexpectedWorker,
            runSummarizer: unexpectedWorker,
            runImageCaption: unexpectedWorker,
            runTextGeneration: unexpectedWorker,
            dispose: async () => {},
        },
        fetchImpl: async (_url, init) => {
            const body = JSON.parse(String(init?.body ?? "{}")) as { input: string | string[] };
            const texts = Array.isArray(body.input) ? body.input : [body.input];
            return new Response(JSON.stringify({ data: texts.map((text) => ({ embedding: vector(text) })) }));
        },
    }).forJob({ db, signal: new AbortController().signal, supaMemoryKey: "memory-secret" });
    return { db, embeddings, fence: () => {} };
}

const items = (result: Awaited<ReturnType<typeof retrieveLanes>>, lane: string) =>
    result.lanes.find((row) => row.lane === lane)!.items;

describe("structured character relationships retrieval", () => {
    it("filters a single off-cast page relationship out (no 1-line bypass) and marks slot filtered", async () => {
        const ada = page("ada", {
            title: "Ada",
            sections: [section("currentState", "Standing watch")],
            relationships: [rel("r1", { kind: "page", pageId: "ben", fallbackName: "Old Ben" }, "Distrusts him")],
        });
        const ben = page("ben", { title: "Ben" });
        const settings = pageSettings();
        const result = await retrieveLanes(unitHost(), {
            events: [],
            threads: [],
            pages: [ada, ben],
            entries: [entry("m1", "Ada inspects the lock.")],
            window: { start: 0, dropped: new Set() },
            stage: ["ada"],
            settings,
            targets: settings.laneTargets,
        });
        const adaItem = items(result, "pages").find(({ id }) => id === "ada")!;
        expect(adaItem.line).toBe("[m:ada] Ada | currentState: Standing watch");
        expect(adaItem.slots).toEqual({
            included: ["currentState"],
            omitted: {
                identity: "empty",
                condition: "empty",
                abilities: "empty",
                relationships: "filtered",
                goals: "empty",
                inventory: "empty",
                openContinuity: "empty",
            },
        });
    });

    it("includes cast page targets using live titles, marks disputes, and excludes self and never-hidden pages", async () => {
        const ada = page("ada", {
            title: "Ada",
            sections: [section("currentState", "At the dock")],
            relationships: [
                rel("r-ben", { kind: "page", pageId: "ben", fallbackName: "Old Ben" }, "Trusted partner", {
                    disputed: true,
                }),
                rel("r-linked", { kind: "page", pageId: "cora", fallbackName: "Cora" }, "Owes a favor"),
                rel("r-always", { kind: "page", pageId: "dax", fallbackName: "Dax" }, "Mentor"),
                rel("r-veiled", { kind: "page", pageId: "veiled", fallbackName: "Veiled" }, "Secret ally"),
                rel("r-self", { kind: "page", pageId: "ada", fallbackName: "Ada" }, "Self-note"),
                rel("r-off", { kind: "page", pageId: "oren", fallbackName: "Oren" }, "Far away"),
            ],
        });
        const ben = page("ben", { title: "Captain Ben", aliases: ["Ben"], links: ["cora"] });
        const cora = page("cora", { title: "Cora" });
        const dax = page("dax", { title: "Dax", contextMode: "always" });
        const veiled = page("veiled", { title: "Veiled", contextMode: "never" });
        const oren = page("oren", { title: "Oren" });
        const settings = pageSettings();
        const result = await retrieveLanes(unitHost(), {
            events: [],
            threads: [],
            pages: [ada, ben, cora, dax, veiled, oren],
            entries: [entry("m1", "Ben arrived with Veiled.")],
            window: { start: 0, dropped: new Set() },
            stage: ["ada"],
            settings,
            targets: settings.laneTargets,
        });
        const adaItem = items(result, "pages").find(({ id }) => id === "ada")!;
        expect(adaItem.line).toBe(
            "[m:ada] Ada | currentState: At the dock | relationships: - Captain Ben (disputed): Trusted partner - Cora: Owes a favor - Dax: Mentor",
        );
        expect(adaItem.slots?.included).toEqual(["currentState", "relationships"]);
    });

    it("filters always-required character relationships against the send cast", async () => {
        const ada = page("ada", {
            title: "Ada",
            contextMode: "always",
            sections: [section("currentState", "Always present")],
            relationships: [
                rel("r-ben", { kind: "page", pageId: "ben" }, "Friend"),
                rel("r-oren", { kind: "page", pageId: "oren" }, "Stranger"),
            ],
        });
        const ben = page("ben", { title: "Ben" });
        const oren = page("oren", { title: "Oren" });
        const settings = pageSettings();
        const result = await retrieveLanes(unitHost(), {
            events: [],
            threads: [],
            pages: [ada, ben, oren],
            entries: [entry("m1", "Ben knocked.")],
            window: { start: 0, dropped: new Set() },
            stage: [],
            settings,
            targets: settings.laneTargets,
        });
        const reqItem = items(result, "required").find(({ id }) => id === "ada")!;
        expect(reqItem.line).toBe("[m:ada] Ada | currentState: Always present | relationships: - Ben: Friend");
    });

    it("includes name-only targets only when mentioned within the last 8 text entries (with Korean particle support)", async () => {
        const ada = page("ada", {
            title: "Ada",
            sections: [section("currentState", "Listening")],
            relationships: [
                rel("r-minsu", { kind: "name", name: "민수" }, "옛 동료"),
                rel("r-old", { kind: "name", name: "OldGuard" }, "Forgotten"),
            ],
        });
        const entries: ReadEntry[] = [
            entry("m0", "OldGuard stood at the post nine messages ago."),
            entry("m1", "민수를 다시 만났다."),
            ...Array.from({ length: 7 }, (_, index) => entry(`m${index + 2}`, `Turn ${index}`)),
        ];
        const settings = pageSettings();
        const result = await retrieveLanes(unitHost(), {
            events: [],
            threads: [],
            pages: [ada],
            entries,
            window: { start: 0, dropped: new Set() },
            stage: ["ada"],
            settings,
            targets: settings.laneTargets,
        });
        const adaItem = items(result, "pages").find(({ id }) => id === "ada")!;
        expect(adaItem.line).toBe("[m:ada] Ada | currentState: Listening | relationships: - 민수: 옛 동료");
    });

    it("reports empty and all-suppressed relationship slots accurately", async () => {
        const emptyRel = page("emptyRel", {
            title: "EmptyRel",
            sections: [section("currentState", "Idle")],
            relationships: [],
        });
        const suppressedRel = page("suppressedRel", {
            title: "SuppressedRel",
            sections: [section("currentState", "Hidden rels")],
            relationships: [rel("r1", { kind: "name", name: "Anyone" }, "Secret", { suppressed: true })],
        });
        const settings = pageSettings();
        const result = await retrieveLanes(unitHost(), {
            events: [],
            threads: [],
            pages: [emptyRel, suppressedRel],
            entries: [entry("m1", "Anyone arrived.")],
            window: { start: 0, dropped: new Set() },
            stage: ["emptyRel", "suppressedRel"],
            settings,
            targets: settings.laneTargets,
        });
        expect(items(result, "pages").find(({ id }) => id === "emptyRel")!.slots?.omitted?.relationships).toBe("empty");
        const supSlots = items(result, "pages").find(({ id }) => id === "suppressedRel")!.slots!;
        expect(supSlots.included).not.toContain("relationships");
        expect(supSlots.omitted?.relationships).toBeUndefined();
    });

    it("warms and ranks character pages by structured relationship vectors and updatedAt", async () => {
        const target = page("target", { title: "Captain Sera", contextMode: "never" });
        const older = page("older", {
            title: "Older",
            relationships: [
                rel("r1", { kind: "page", pageId: "target", fallbackName: "Captain Sera" }, "Harbor debt", {
                    updatedAt: 50,
                }),
            ],
        });
        const newer = page("newer", {
            title: "Newer",
            relationships: [rel("r2", { kind: "name", name: "Dockmaster" }, "Harbor debt", { updatedAt: 100 })],
        });
        const warmed = recordVectorTexts({ events: [], pages: [target, older, newer] }, { events: false, pages: true });
        expect(warmed.pages).toEqual([
            "Newer: relationships - Dockmaster: Harbor debt",
            "Older: relationships - Captain Sera: Harbor debt",
        ]);

        const settings = pageSettings();
        const result = await retrieveLanes(
            unitHost((text) => (text.includes("Dockmaster") || text.includes("query") ? [1, 0] : [0, 1])),
            {
                events: [],
                threads: [],
                pages: [older, newer],
                entries: [entry("m1", "query Dockmaster")],
                window: { start: 0, dropped: new Set() },
                stage: [],
                settings,
                targets: settings.laneTargets,
            },
        );
        const ranked = items(result, "pages").find(({ id }) => id === "newer");
        expect(ranked?.reason).toBe("similarity");
        expect(ranked?.line).toBe("[m:newer] Newer | relationships: - Dockmaster: Harbor debt");
    });

    it("keeps legacy plain-text relationshipBody filtering when relationships array is absent", async () => {
        const ada = page("ada", {
            title: "Ada",
            sections: [section("currentState", "Waiting"), section("relationships", "- Ben: Ally\n- Oren: Rival")],
        });
        const ben = page("ben", { title: "Ben" });
        const oren = page("oren", { title: "Oren" });
        const settings = pageSettings();
        const result = await retrieveLanes(unitHost(), {
            events: [],
            threads: [],
            pages: [ada, ben, oren],
            entries: [entry("m1", "Ben entered.")],
            window: { start: 0, dropped: new Set() },
            stage: ["ada"],
            settings,
            targets: settings.laneTargets,
        });
        expect(items(result, "pages").find(({ id }) => id === "ada")!.line).toBe(
            "[m:ada] Ada | currentState: Waiting | relationships: - Ben: Ally",
        );
    });

    it("keeps scene.placePageId on stage and expands 1-hop across pinned structured relationships only", async () => {
        const scene = page("scene", {
            type: "scene",
            title: "Scene",
            contextMode: "always",
            participants: ["ada"],
            placePageId: "harbor",
            sections: [section("place", "North Harbor")],
        });
        const harbor = page("harbor", {
            type: "location",
            title: "North Harbor",
            sections: [section("overview", "Busy stone pier")],
        });
        const ada = page("ada", {
            title: "Ada",
            sections: [section("currentState", "Patrolling")],
            relationships: [
                rel("r-ben", { kind: "page", pageId: "ben" }, "Sworn partner", { pinned: true }),
                rel("r-oren", { kind: "page", pageId: "oren" }, "Casual acquaintance"),
                rel("r-veiled", { kind: "page", pageId: "veiled" }, "Hidden ally", { pinned: true }),
            ],
        });
        const ben = page("ben", { title: "Ben", sections: [section("currentState", "Holding watch")] });
        const oren = page("oren", { title: "Oren", sections: [section("currentState", "Away")] });
        const veiled = page("veiled", { title: "Veiled", contextMode: "never" });
        const quietMessages = Array.from({ length: 10 }, (_, i) => entry(`m-${i}`, `Quiet turn ${i}`));
        const settings = pageSettings();

        const result = await retrieveLanes(
            unitHost(),
            {
                events: [],
                threads: [],
                pages: [scene, harbor, ada, ben, oren, veiled],
                entries: quietMessages,
                window: { start: 0, dropped: new Set() },
                stage: ["ada"],
                settings,
                targets: settings.laneTargets,
            },
            { embeddings: false },
        );
        const pageItems = items(result, "pages");
        expect(pageItems.find(({ id }) => id === "harbor")?.reason).toBe("onStage");
        expect(pageItems.find(({ id }) => id === "ben")?.reason).toBe("linked");
        expect(pageItems.find(({ id }) => id === "oren")).toBeUndefined();
        expect(pageItems.find(({ id }) => id === "veiled")).toBeUndefined();
        expect(pageItems.find(({ id }) => id === "ada")!.line).toBe(
            "[m:ada] Ada | currentState: Patrolling | relationships: - Ben: Sworn partner",
        );

        // If the linked scene location is marked never, it stays excluded everywhere.
        const hiddenResult = await retrieveLanes(unitHost(), {
            events: [],
            threads: [],
            pages: [scene, { ...harbor, contextMode: "never" }, ada, ben],
            entries: quietMessages,
            window: { start: 0, dropped: new Set() },
            stage: ["ada"],
            settings,
            targets: settings.laneTargets,
        });
        expect(items(hiddenResult, "pages").find(({ id }) => id === "harbor")).toBeUndefined();
    });
});
