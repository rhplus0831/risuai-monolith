// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { MemoryPage, MemoryRelationship } from "../../../../../shared/structuredMemory.ts";
import { memoryRecords } from "../../../tests/memoryFixtures.ts";
import type { ReadEntry } from "./lanes.ts";
import { recordVectorTexts, retrieveLanes } from "./retrieve.ts";
import { entry, harness, items, pageSettings, section } from "./tests/retrieveHarness.ts";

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

describe("structured character relationships retrieval", () => {
    it("filters a single off-cast page relationship out (no 1-line bypass) and marks slot filtered", async () => {
        const ada = page("ada", {
            title: "Ada",
            sections: [section("currentState", "Standing watch")],
            relationships: [rel("r1", { kind: "page", pageId: "ben", fallbackName: "Old Ben" }, "Distrusts him")],
        });
        const ben = page("ben", { title: "Ben" });
        const settings = pageSettings();
        const result = await retrieveLanes(harness().host, {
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
        const result = await retrieveLanes(harness().host, {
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
        const result = await retrieveLanes(harness().host, {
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
        const result = await retrieveLanes(harness().host, {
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
        const result = await retrieveLanes(harness().host, {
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

        // Both pages have only a visible relationship. The older page has the stronger match.
        const olderMatch = page("older", {
            title: "Older",
            relationships: [rel("r1", { kind: "name", name: "Dockmaster" }, "Owes a favor", { updatedAt: 50 })],
        });
        const settings = pageSettings();
        const { host } = harness((text) => (text.includes("Newer:") ? [0.8, 0.6] : [1, 0]));
        const result = await retrieveLanes(host, {
            events: [],
            threads: [],
            pages: [olderMatch, newer],
            entries: [entry("m1", "The Dockmaster arrived.")],
            window: { start: 0, dropped: new Set() },
            stage: [],
            settings,
            targets: settings.laneTargets,
        });
        const ranked = items(result, "pages");
        expect(ranked).toMatchObject([
            { id: "newer", reason: "similarity", line: "[m:newer] Newer | relationships: - Dockmaster: Harbor debt" },
            { id: "older", reason: "similarity", line: "[m:older] Older | relationships: - Dockmaster: Owes a favor" },
        ]);
        expect(ranked[0].score).toBeLessThan(ranked[1].score);
    });

    it("keeps legacy plain-text relationshipBody filtering when relationships array is absent", async () => {
        const ada = page("ada", {
            title: "Ada",
            sections: [section("currentState", "Waiting"), section("relationships", "- Ben: Ally\n- Oren: Rival")],
        });
        const ben = page("ben", { title: "Ben" });
        const oren = page("oren", { title: "Oren" });
        const settings = pageSettings();
        const result = await retrieveLanes(harness().host, {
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
            harness().host,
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
        const hiddenResult = await retrieveLanes(harness().host, {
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

    it("filters legacy multi-line relationship prose using normalized aliases and cast membership", async () => {
        const ada = page("ada", {
            title: "Ada",
            sections: [
                section("currentState", "Ready"),
                section(
                    "relationships",
                    [
                        "- Old Ben: Watches the pier together",
                        "- Ada and Oren: Old rivalry",
                        "- Town guard: Neutral",
                    ].join("\n"),
                ),
            ],
        });
        const ben = page("ben", { title: "Benjamin", aliases: ["  Old   Ben  "] });
        const oren = page("oren", { title: "Oren" });
        const settings = pageSettings();

        const result = await retrieveLanes(harness().host, {
            events: [],
            threads: [],
            pages: [ada, ben, oren],
            entries: [entry("m1", "Benjamin waves from the dock.")],
            window: { start: 0, dropped: new Set() },
            stage: ["ada"],
            settings,
            targets: settings.laneTargets,
        });

        const adaLine = items(result, "pages").find(({ id }) => id === "ada")!.line;
        expect(adaLine).toContain("Old Ben: Watches the pier together");
        expect(adaLine).toContain("Town guard: Neutral");
        expect(adaLine).not.toContain("Old rivalry");
    });

    it("leaves out what a hidden page's name was given for under split placement alone", async () => {
        const [veiled, ada] = [page("veiled", { title: "Veiled", contextMode: "never" }), page("ada")];
        const legacy = (id: string, body: string, fields: Partial<MemoryPage> = {}) =>
            page(id, { title: id, sections: [section("relationships", body)], ...fields });
        const pages = [
            veiled,
            { ...ada, relationships: [rel("r1", { kind: "name", name: "Veiled" }, "Fears it")] },
            legacy("ben", "- Veiled: Hunts it\n- Oren: Rival"),
            legacy("cole", "Veiled: Serves it", { contextMode: "always" }),
        ];
        const settings = pageSettings();
        const [split, whole] = await Promise.all(
            [true, false].map((useDynamicSlot) =>
                retrieveLanes(harness().host, {
                    events: [],
                    threads: [],
                    pages,
                    entries: [entry("m1", "Veiled and Oren pass.")],
                    window: { start: 0, dropped: new Set() },
                    stage: ["ada", "ben"],
                    settings,
                    targets: settings.laneTargets,
                    useDynamicSlot,
                }),
            ),
        );
        const lines = (result: typeof split) => [...items(result, "required"), ...items(result, "pages")];
        expect(lines(whole).map(({ line }) => line)).toEqual([
            "[m:cole] cole | relationships: Veiled: Serves it",
            "[m:ada] ada | relationships: - Veiled: Fears it",
            "[m:ben] ben | relationships: - Veiled: Hunts it - Oren: Rival",
        ]);
        expect(lines(split).map(({ line }) => line)).toEqual(["[m:ben] ben | relationships: - Oren: Rival"]);
        expect(split.excluded.filter(({ id }) => id !== "veiled")).toEqual([
            { id: "cole", kind: "page", lane: "required", reason: "never" },
            { id: "ada", kind: "page", lane: "pages", reason: "never" },
        ]);
        expect(whole.excluded.map(({ id }) => id)).toEqual(["veiled"]);
    });
});
