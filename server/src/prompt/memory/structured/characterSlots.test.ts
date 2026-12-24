// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Message } from "../../../../../shared/database.ts";
import { createHypaV3Preset } from "../../../../../shared/hypaV3Presets.ts";
import type { OpenAIChat } from "../../../../../shared/openai.ts";
import { resolveModelInfo } from "../../../../../shared/llm/models.ts";
import { ChatTokenCounter } from "../../../../../shared/prompt/chatTokens.ts";
import { createTokenizers } from "../../tokenizers/index.ts";
import {
    CHARACTER_DYNAMIC_SLOTS,
    CHARACTER_LONG_TERM_SLOTS,
    CHARACTER_MID_TERM_SLOTS,
    CHARACTER_SECTION_SLOTS,
    itemFragmentTag,
    itemTag,
    type MemoryFact,
    type MemoryPage,
    type MemoryPageEntry,
    type MemoryRelationship,
} from "../../../../../shared/structuredMemory.ts";
import type { MemoryTokenizer } from "../host.ts";
import {
    compareMemoryItems,
    extractTaggedMemoryItems,
} from "../../../tests/fixtures/memory/structured/cacheDiagnostics.ts";
import { scoreProbe } from "../../../tests/fixtures/memory/structured/evaluate.ts";
import { stripCardItemTags } from "./card.ts";
import { buildPlacedMemoryCard, type PlacedMemoryCard } from "./placement.ts";
import { readEntries, selectMemory, type MemorySelectionInput } from "./step.ts";
import { harness, page, section } from "./tests/retrieveHarness.ts";

const charTokenizer: MemoryTokenizer = { tokenizeChat: async ({ content }) => content.length };

const entryOf = (
    slot: MemoryPageEntry["slot"],
    id: string,
    label: string,
    text: string,
    fields: Partial<MemoryPageEntry> = {},
): MemoryPageEntry => ({
    id,
    slot,
    label,
    text,
    pinned: true,
    updatedAt: 1,
    provenance: [],
    sources: [],
    locked: false,
    ...fields,
});

const relationshipOf = (
    id: string,
    targetPageId: string,
    standing: string,
    fields: Partial<MemoryRelationship> = {},
): MemoryRelationship => ({
    id,
    target: { kind: "page", pageId: targetPageId },
    standing,
    pinned: true,
    updatedAt: 1,
    provenance: [],
    sources: [],
    locked: false,
    ...fields,
});

const factOf = (
    id: string,
    fact: string,
    holders: MemoryFact["holders"],
    fields: Partial<MemoryFact> = {},
): MemoryFact => ({
    id,
    fact,
    visibility: "secret",
    holders,
    quote: fact,
    provenance: [],
    sources: [],
    locked: false,
    updatedAt: 1,
    ...fields,
});

function fullCharacter(
    index: number,
    options: {
        id?: string;
        title?: string;
        contextMode?: MemoryPage["contextMode"];
        identity?: string;
        abilities?: string;
        relationshipTargetId?: string;
        relationshipStanding?: string;
        goal?: string;
        inventory?: string;
        openContinuity?: string;
        currentState?: string;
        condition?: string;
    } = {},
): MemoryPage {
    const pad = String(index).padStart(2, "0");
    const id = options.id ?? `char-${pad}`;
    const title = options.title ?? `Character ${pad}`;
    return page(id, {
        type: "character",
        title,
        contextMode: options.contextMode ?? "auto",
        sections: [
            section("identity", options.identity ?? `Veteran scout number ${pad}`),
            section("currentState", options.currentState ?? `Standing watch at post ${pad}`),
        ],
        relationships: options.relationshipTargetId
            ? [
                  relationshipOf(
                      `rel-${pad}`,
                      options.relationshipTargetId,
                      options.relationshipStanding ?? `Trusted ally of ${options.relationshipTargetId}`,
                  ),
              ]
            : [],
        entries: [
            entryOf("abilities", `ab-${pad}`, "Tracking", options.abilities ?? `Tracks trails in sector ${pad}`),
            entryOf("goals", `go-${pad}`, "Mission", options.goal ?? `Secure sector ${pad}`),
            entryOf("inventory", `inv-${pad}`, "Lantern", options.inventory ?? `Brass lantern #${pad}`),
            entryOf("openContinuity", `oc-${pad}`, "Signal", options.openContinuity ?? `Awaiting flare ${pad}`),
            entryOf("condition", `cond-${pad}`, "Stamina", options.condition ?? `Rested (${pad})`),
        ],
    });
}

function buildSelectionInput(
    messages: Message[],
    options: {
        memoryTokens?: number;
        structured?: Record<string, unknown>;
        placement?: MemorySelectionInput["placement"];
        useDynamicSlot?: boolean;
        tokenizer?: MemoryTokenizer;
    } = {},
): MemorySelectionInput {
    // Unit cosine = 1 for every section so `identity` clears RETRIEVAL_LIMITS.pageSimilarity deterministically.
    const { host } = harness(() => [1, 0]);
    const chats: OpenAIChat[] = messages.map(({ role, data, chatId }) => ({
        role: role === "char" ? "assistant" : "user",
        content: data,
        memo: chatId,
    }));
    const tokenizer = options.tokenizer ?? charTokenizer;
    const currentTokens = chats.reduce((sum, chat) => sum + chat.content.length, 0);
    const preset = createHypaV3Preset(
        "Structured",
        {
            budgetMode: "tokens",
            memoryBudgetTokens: options.memoryTokens ?? 20000,
            structured: {
                windowTurns: 4,
                laneSplit: "manual",
                flowEvents: 0,
                flowKeyLineEvents: 0,
                requiredCap: 4000,
                laneTargets: { flow: 0, pages: 16000, events: 0, evidence: 0, threads: 0 },
                ...options.structured,
            },
        },
        "character-slots-test",
    );
    return {
        host: { ...host, db: { ...host.db, maxResponse: 0 } },
        settings: preset.settings,
        tokenizer,
        chats,
        historyStart: 0,
        entries: readEntries(chats, messages),
        messages,
        currentTokens,
        maxContextTokens: 100000,
        continueMessageId: undefined,
        tooMuchToken: "too much",
        useDynamicSlot: options.useDynamicSlot ?? true,
        ...(options.placement ? { placement: options.placement } : {}),
    };
}

const baseMessages: Message[] = [
    { chatId: "m1", role: "user", data: "Report status across the perimeter." },
    { chatId: "m2", role: "char", data: "All posts checking in." },
    { chatId: "m3", role: "user", data: "Hold positions and watch the gate." },
];

async function runSelect(
    messages: Message[],
    records: Parameters<typeof selectMemory>[1],
    options: Parameters<typeof buildSelectionInput>[1] = {},
) {
    const result = await selectMemory(buildSelectionInput(messages, options), records);
    if (result.type !== "selected") {
        throw new Error(`Expected selected memory, got ${result.type}: ${result.error}`);
    }
    return result;
}

describe("character slot tier partitioning and fragment tags", () => {
    it("partitions CHARACTER_SECTION_SLOTS into disjoint exhaustive longTerm, midTerm, and dynamic tiers", () => {
        const combined = [...CHARACTER_LONG_TERM_SLOTS, ...CHARACTER_MID_TERM_SLOTS, ...CHARACTER_DYNAMIC_SLOTS];
        expect(new Set(combined).size).toBe(combined.length);
        expect(new Set(combined)).toEqual(new Set(CHARACTER_SECTION_SLOTS));
    });

    it("encodes spaces, #, :, ], non-ASCII, and lone surrogates in itemFragmentTag without colliding with itemTag", () => {
        const trickyIds = ["char #1: 한 글", "a]b#c d", "lone-\ud800-surrogate"];
        for (const id of trickyIds) {
            const base = itemTag({ lane: "pages", id });
            const frag = itemFragmentTag({ lane: "pages", id }, "longTerm");
            expect(frag).not.toBe(base);
            expect(frag.startsWith(`${base.slice(0, -1)}#`)).toBe(true);
            expect(frag.endsWith("#longTerm]")).toBe(true);
            // Only the fragment delimiter `#` appears unencoded inside the bracketed tag.
            expect(frag.split("#")).toHaveLength(2);
            expect(frag).not.toMatch(/\s/);
        }
    });
});

describe("ten-character split-tier simulation with committed prefix reuse", () => {
    function tenCharacters(): MemoryPage[] {
        return Array.from({ length: 10 }, (_, idx) => {
            const n = idx + 1;
            const next = ((idx + 1) % 10) + 1;
            return fullCharacter(n, {
                relationshipTargetId: `char-${String(next).padStart(2, "0")}`,
                relationshipStanding: `Allied with scout ${String(next).padStart(2, "0")}`,
            });
        });
    }

    it("keeps all 10 characters' stable longTerm and midTerm lines byte-identical when only 1 character moves", async () => {
        const cast = tenCharacters();
        const stage = cast.map(({ id }) => id);

        const turn1 = await runSelect(baseMessages, { events: [], pages: cast, threads: [], facts: [], stage });
        expect(turn1.prefixMemory).toBe(true);
        expect(turn1.placement?.rebuilt).toBe(true);
        expect(turn1.items).toHaveLength(10);
        expect(turn1.itemFragments).toHaveLength(10);

        const longTerm1 = turn1.chats[0].content;
        const midTerm1 = turn1.midTerm!.content;
        const volatile1 = turn1.volatile!.content;
        expect(longTerm1).toContain("Character profiles:");
        expect(longTerm1).not.toContain("Ongoing details:");
        expect(midTerm1).toContain("Ongoing details:");
        expect(volatile1).toContain("Related pages:");

        for (let i = 0; i < 10; i++) {
            const id = `char-${String(i + 1).padStart(2, "0")}`;
            expect(longTerm1).toContain(`[m:${id}#longTerm]`);
            expect(longTerm1).not.toContain(`[m:${id}#midTerm]`);
            expect(longTerm1).not.toContain(`[m:${id}#dynamic]`);
            expect(midTerm1).toContain(`[m:${id}#midTerm]`);
            expect(midTerm1).not.toContain(`[m:${id}#longTerm]`);
            expect(midTerm1).not.toContain(`[m:${id}#dynamic]`);
            expect(volatile1).toContain(`[m:${id}#dynamic]`);
            expect(volatile1).not.toContain(`[m:${id}#longTerm]`);
            expect(volatile1).not.toContain(`[m:${id}#midTerm]`);
            expect(turn1.items[i].id).toBe(id);
            expect(turn1.items[i].slots?.included).toEqual([...CHARACTER_SECTION_SLOTS]);
            expect(turn1.itemFragments![i]).toEqual([
                { tag: `[m:${id}#longTerm]`, slots: ["identity", "abilities"] },
                { tag: `[m:${id}#midTerm]`, slots: ["relationships", "goals", "inventory", "openContinuity"] },
                { tag: `[m:${id}#dynamic]`, slots: ["currentState", "condition"] },
            ]);
        }
        const sumItemTokens1 = turn1.items.reduce((sum, item) => sum + item.tokens, 0);
        expect(turn1.lanes.find(({ lane }) => lane === "pages")?.spent).toBe(sumItemTokens1);

        // Turn 2: Only character 03 moves and takes an injury; all 10 characters' longTerm/midTerm stay untouched.
        const castTurn2 = cast.map((char) =>
            char.id === "char-03"
                ? {
                      ...char,
                      sections: char.sections.map((s) =>
                          s.heading === "currentState" ? { ...s, body: "Sprinting across the eastern courtyard" } : s,
                      ),
                      entries: char.entries!.map((e) =>
                          e.slot === "condition" ? { ...e, text: "Sprained ankle (03)" } : e,
                      ),
                  }
                : char,
        );
        const turn2Messages: Message[] = [
            ...baseMessages,
            { chatId: "m4", role: "char", data: "Scout 03 shifted east." },
            { chatId: "m5", role: "user", data: "Confirm perimeter status." },
        ];

        const turn2 = await runSelect(
            turn2Messages,
            { events: [], pages: castTurn2, threads: [], facts: [], stage },
            { placement: { previous: turn1.placement } },
        );

        expect(turn2.placement?.rebuilt).toBe(false);
        expect(turn2.placement?.longTermRebuilt).toBe(false);
        expect(turn2.placement?.midTermRebuilt).toBe(false);
        expect(turn2.placement?.rebuildScope).toBe("none");
        expect(turn2.placement?.compactionCount).toBe(turn1.placement?.compactionCount);
        expect(turn2.chats[0].content).toBe(longTerm1);
        expect(turn2.midTerm!.content).toBe(midTerm1);
        expect(turn2.volatile!.content).toContain("Sprinting across the eastern courtyard");
        expect(turn2.volatile!.content).toContain("Sprained ankle (03)");
        expect(turn2.volatile!.content).not.toContain("Standing watch at post 03");
        expect(turn2.items).toHaveLength(10);
        expect(turn2.items.map(({ id }) => id)).toEqual(turn1.items.map(({ id }) => id));
        const sumItemTokens2 = turn2.items.reduce((sum, item) => sum + item.tokens, 0);
        expect(turn2.lanes.find(({ lane }) => lane === "pages")?.spent).toBe(sumItemTokens2);
        for (const item of turn2.items) {
            expect(item.slots?.included).toEqual([...CHARACTER_SECTION_SLOTS]);
        }
    });

    it("keeps secret knowledge and unaware updates dynamic with zero prefix churn, and immediately invalidates on relationship flips", async () => {
        const cast = tenCharacters();
        const stage = cast.map(({ id }) => id);
        const secretA = factOf("f-vault", "The vault key is hidden under the bell", [
            { pageId: "char-01", stance: "knows" },
        ]);

        const turn1 = await runSelect(baseMessages, {
            events: [],
            pages: cast,
            threads: [],
            facts: [secretA],
            stage,
        });
        const stable1 = turn1.chats[0].content;
        expect(stable1).not.toContain("vault key");
        expect(turn1.volatile!.content).toContain('knows: "The vault key is hidden under the bell"');
        expect(turn1.volatile!.content).toContain('does not know: "The vault key is hidden under the bell"');

        // Turn 2: Secret revealed to char-02, plus a new secret added for char-03 -> dynamic only, prefix byte-identical!
        const secretARevealed = factOf("f-vault", "The vault key is hidden under the bell", [
            { pageId: "char-01", stance: "knows" },
            { pageId: "char-02", stance: "knows" },
        ]);
        const secretB = factOf("f-gate", "The south gate lock is jammed", [{ pageId: "char-03", stance: "believes" }]);
        const turn2 = await runSelect(
            baseMessages,
            { events: [], pages: cast, threads: [], facts: [secretARevealed, secretB], stage },
            { placement: { previous: turn1.placement } },
        );
        expect(turn2.placement?.rebuilt).toBe(false);
        expect(turn2.chats[0].content).toBe(stable1);
        expect(turn2.chats[0].content).not.toContain("south gate lock");
        const char02Dynamic = turn2
            .volatile!.content.split("\n")
            .find((line) => line.startsWith("[m:char-02#dynamic] "))!;
        expect(char02Dynamic).toContain('knows: "The vault key is hidden under the bell"');
        expect(char02Dynamic).not.toContain('does not know: "The vault key is hidden under the bell"');
        expect(char02Dynamic).toContain('does not know: "The south gate lock is jammed"');

        // Turn 3: Relationship standing flips on char-04 -> refreshes ONLY midTerm immediately while keeping longTerm byte-identical!
        const castFlipped = cast.map((char) =>
            char.id === "char-04"
                ? {
                      ...char,
                      relationships: [relationshipOf("rel-04", "char-05", "Sworn enemy after the harbor betrayal")],
                  }
                : char,
        );
        const turn3 = await runSelect(
            baseMessages,
            { events: [], pages: castFlipped, threads: [], facts: [secretARevealed, secretB], stage },
            { placement: { previous: turn2.placement } },
        );
        expect(turn3.placement?.rebuilt).toBe(false);
        expect(turn3.placement?.longTermRebuilt).toBe(false);
        expect(turn3.placement?.midTermRebuilt).toBe(false);
        expect(turn3.placement?.rebuildScope).toBe("none");
        expect(turn3.placement?.rebuildReason).toBe("none");
        expect(turn3.chats[0].content).toBe(stable1);
        expect(turn3.midTerm!.content).toContain("Sworn enemy after the harbor betrayal");
        expect(turn3.midTerm!.content).not.toContain("Allied with scout 05");
        expect(turn3.volatile!.content).not.toContain("Allied with scout 05");
    });

    it("invalidates immediately on identity edit or never mode, keeps midTerm fresh on suppression, and retains off-stage longTerm until compaction", async () => {
        const cast = tenCharacters();
        const stage = cast.map(({ id }) => id);
        const baseline = await runSelect(baseMessages, { events: [], pages: cast, threads: [], facts: [], stage });

        // 1. Edit identity on char-05.
        const editedIdentity = cast.map((char) =>
            char.id === "char-05"
                ? {
                      ...char,
                      sections: char.sections.map((s) =>
                          s.heading === "identity" ? { ...s, body: "Disguised royal courier" } : s,
                      ),
                  }
                : char,
        );
        const afterIdentity = await runSelect(
            baseMessages,
            { events: [], pages: editedIdentity, threads: [], facts: [], stage },
            { placement: { previous: baseline.placement } },
        );
        expect(afterIdentity.placement?.rebuilt).toBe(true);
        expect(afterIdentity.placement?.rebuildReason).toBe("longTerm_changed");
        expect(afterIdentity.chats[0].content).toContain("Disguised royal courier");
        expect(afterIdentity.chats[0].content).not.toContain("Veteran scout number 05");

        // 2. Suppress inventory on char-06 -> refreshes ONLY midTerm while keeping longTerm byte-identical!
        const suppressedInventory = cast.map((char) =>
            char.id === "char-06"
                ? {
                      ...char,
                      entries: char.entries!.map((e) => (e.slot === "inventory" ? { ...e, suppressed: true } : e)),
                  }
                : char,
        );
        const afterSuppress = await runSelect(
            baseMessages,
            { events: [], pages: suppressedInventory, threads: [], facts: [], stage },
            { placement: { previous: baseline.placement } },
        );
        expect(afterSuppress.placement?.rebuilt).toBe(false);
        expect(afterSuppress.placement?.longTermRebuilt).toBe(false);
        expect(afterSuppress.placement?.midTermRebuilt).toBe(false);
        expect(afterSuppress.placement?.rebuildScope).toBe("none");
        expect(afterSuppress.chats[0].content).toBe(baseline.chats[0].content);
        expect(afterSuppress.midTerm!.content).not.toContain("Brass lantern #06");
        expect(afterSuppress.volatile!.content).not.toContain("Brass lantern #06");

        // 3. Hide char-07 with contextMode: "never".
        const hiddenChar = cast.map((char) =>
            char.id === "char-07" ? { ...char, contextMode: "never" as const } : char,
        );
        const afterHide = await runSelect(
            baseMessages,
            { events: [], pages: hiddenChar, threads: [], facts: [], stage },
            { placement: { previous: baseline.placement } },
        );
        expect(afterHide.placement?.rebuilt).toBe(true);
        expect(afterHide.placement?.rebuildReason).toBe("longTerm_changed");
        expect(afterHide.chats[0].content).not.toContain("char-07");
        expect(afterHide.chats[0].content).not.toContain("Character 07");
        expect(afterHide.volatile!.content).not.toContain("char-07");
        expect(afterHide.items.some(({ id }) => id === "char-07")).toBe(false);

        // 4. Drop char-08 from retrieval (off stage, unlinked, and similarity below floor via orthogonal vector):
        //    committed #longTerm stays verbatim in stable across fast reuse, absent from midTerm/volatile,
        //    and is cleanly evicted when compaction runs.
        const { host } = harness((text) => (text.includes("Character 08") ? [0, 1] : [1, 0]));
        const stageWithout08 = stage.filter((id) => id !== "char-08");
        const castUnlinked08 = cast.map((char) => ({
            ...char,
            relationships: char.relationships!.filter(
                (rel) => rel.target.kind !== "page" || rel.target.pageId !== "char-08",
            ),
        }));
        const inputDrop = buildSelectionInput(baseMessages, {
            placement: { previous: baseline.placement, now: 1_000_000 },
        });
        const afterDrop = await selectMemory(
            { ...inputDrop, host: { ...host, db: { ...host.db, maxResponse: 0 } } },
            { events: [], pages: castUnlinked08, threads: [], facts: [], stage: stageWithout08 },
        );
        expect(afterDrop.type).toBe("selected");
        if (afterDrop.type !== "selected") throw new Error("Expected selected");
        expect(afterDrop.placement?.rebuilt).toBe(false);
        expect(afterDrop.chats[0].content).toBe(baseline.chats[0].content);
        expect(afterDrop.midTerm!.content).not.toContain("char-08");
        expect(afterDrop.volatile!.content).not.toContain("char-08");
        const retained08 = afterDrop.items.find(({ id }) => id === "char-08");
        expect(retained08).toMatchObject({
            id: "char-08",
            lane: "pages",
            slots: { included: ["identity", "abilities"] },
        });
        expect(afterDrop.excluded.some(({ id }) => id === "char-08")).toBe(false);

        const afterCompaction = await selectMemory(
            {
                ...buildSelectionInput(baseMessages, {
                    placement: { previous: afterDrop.placement, forceRebuild: true, now: 1_010_000 },
                }),
                host: { ...host, db: { ...host.db, maxResponse: 0 } },
            },
            { events: [], pages: castUnlinked08, threads: [], facts: [], stage: stageWithout08 },
        );
        expect(afterCompaction.type).toBe("selected");
        if (afterCompaction.type !== "selected") throw new Error("Expected selected");
        expect(afterCompaction.placement?.rebuilt).toBe(true);
        expect(afterCompaction.placement?.rebuildReason).toBe("forced");
        expect(afterCompaction.chats[0].content).not.toContain("char-08");
        expect(afterCompaction.volatile!.content).not.toContain("char-08");
        expect(afterCompaction.items.some(({ id }) => id === "char-08")).toBe(false);
        expect(afterCompaction.excluded).toContainEqual({
            id: "char-08",
            kind: "page",
            lane: "pages",
            reason: "not-relevant",
        });
    });

    it("stages a newly arriving character and newly populated midTerm fragment in volatile until flush threshold", async () => {
        const ada = page("ada", {
            type: "character",
            title: "Ada",
            sections: [section("identity", "Harbor archivist"), section("currentState", "Reading ledgers")],
            relationships: [],
            entries: [],
        });
        const turn1 = await runSelect(
            baseMessages,
            { events: [], pages: [ada], threads: [], facts: [], stage: ["ada"] },
            { placement: { policy: { prefixFlushItems: 3 } } },
        );
        const stable1 = turn1.chats[0].content;
        expect(stable1).toContain("[m:ada#longTerm]");
        expect(stable1).not.toContain("[m:ada#midTerm]");

        // Turn 2: Ada gains a newly populated midTerm inventory entry (1 staged fragment < prefixFlushItems=3).
        const adaWithInventory: MemoryPage = {
            ...ada,
            entries: [entryOf("inventory", "inv-key", "Ledger Key", "Iron key to cellar")],
        };
        const turn2 = await runSelect(
            baseMessages,
            { events: [], pages: [adaWithInventory], threads: [], facts: [], stage: ["ada"] },
            { placement: { previous: turn1.placement, policy: { prefixFlushItems: 3 } } },
        );
        expect(turn2.placement?.rebuilt).toBe(false);
        expect(turn2.chats[0].content).toBe(stable1);
        expect(turn2.midTerm!.content).toContain("Ongoing details:");
        expect(turn2.midTerm!.content).toContain("[m:ada#midTerm]");
        expect(turn2.midTerm!.content).toContain("Iron key to cellar");
        expect(turn2.volatile!.content).not.toContain("[m:ada#midTerm]");
        expect(turn2.volatile!.content).toContain("[m:ada#dynamic]");
        expect(turn2.items).toHaveLength(1);
        expect(turn2.items[0].slots?.included).toEqual(["identity", "currentState", "inventory"]);
        expect(turn2.itemFragments![0]).toEqual([
            { tag: "[m:ada#longTerm]", slots: ["identity"] },
            { tag: "[m:ada#midTerm]", slots: ["inventory"] },
            { tag: "[m:ada#dynamic]", slots: ["currentState"] },
        ]);

        // Turn 3: Two new characters Ben and Cora arrive -> 2 new longTerm fragments reach prefixFlushItems=2 -> flush!
        const ben = fullCharacter(2, { id: "ben", title: "Ben" });
        const cora = fullCharacter(3, { id: "cora", title: "Cora" });
        const turn3 = await runSelect(
            baseMessages,
            { events: [], pages: [adaWithInventory, ben, cora], threads: [], facts: [], stage: ["ada", "ben", "cora"] },
            { placement: { previous: turn2.placement, policy: { prefixFlushItems: 2 } } },
        );
        expect(turn3.placement?.rebuilt).toBe(true);
        expect(turn3.chats[0].content).toContain("[m:ada#longTerm]");
        expect(turn3.chats[0].content).toContain("[m:ben#longTerm]");
        expect(turn3.chats[0].content).toContain("[m:cora#longTerm]");
        expect(turn3.midTerm!.content).toContain("[m:ada#midTerm]");
        expect(turn3.midTerm!.content).toContain("[m:ben#midTerm]");
        expect(turn3.midTerm!.content).toContain("[m:cora#midTerm]");
        expect(turn3.volatile!.content).not.toContain("[m:ada#midTerm]");
        expect(turn3.volatile!.content).not.toContain("[m:ben#longTerm]");
        expect(turn3.volatile!.content).not.toContain("[m:ben#midTerm]");

        // Also verify a brand-new character below flush threshold is staged into volatile without mutating longTerm or midTerm.
        const dave = fullCharacter(4, { id: "dave", title: "Dave" });
        const turn4 = await runSelect(
            baseMessages,
            {
                events: [],
                pages: [adaWithInventory, ben, cora, dave],
                threads: [],
                facts: [],
                stage: ["ada", "ben", "cora", "dave"],
            },
            { placement: { previous: turn3.placement, policy: { prefixFlushItems: 5 } } },
        );
        expect(turn4.placement?.rebuilt).toBe(false);
        expect(turn4.chats[0].content).toBe(turn3.chats[0].content);
        expect(turn4.chats[0].content).not.toContain("[m:dave#");
        expect(turn4.midTerm!.content).toContain("[m:dave#midTerm]");
        expect(turn4.volatile!.content).toContain("[m:dave#longTerm]");
        expect(turn4.volatile!.content).toContain("[m:dave#dynamic]");
    });
});

describe("tight-budget fast reuse, required cap, and split-slot edge cases", () => {
    it("omits unadmitted dynamic fragments from slots.included and itemFragments when tight budget prevents lending on fast reuse", async () => {
        const longLine = "[m:ada#longTerm] Ada | identity: Archivist";
        const midLine = "[m:ada#midTerm] Ada | inventory: - Key: Iron";
        const smallDynamic = "[m:ada#dynamic] Ada | currentState: Idle";
        const hugeDynamic = `[m:ada#dynamic] Ada | currentState: ${"Moving rapidly across the hall ".repeat(20).trim()}`;
        const rawSlots = {
            included: ["identity", "currentState", "inventory"] as const,
            omitted: {
                condition: "empty" as const,
                abilities: "empty" as const,
                relationships: "empty" as const,
                goals: "empty" as const,
                openContinuity: "empty" as const,
            },
        };

        const makeLane = (dynLine: string, target: number) => ({
            lane: "pages" as const,
            target,
            items: [
                {
                    id: "ada",
                    kind: "page" as const,
                    lane: "pages" as const,
                    reason: "onStage",
                    tier: "dynamic" as const,
                    score: 1,
                    order: 0,
                    line: `[m:ada] Ada | identity: Archivist | currentState: ...`,
                    slots: { included: [...rawSlots.included], omitted: { ...rawSlots.omitted } },
                    fragments: [
                        {
                            key: "longTerm" as const,
                            tier: "longTerm" as const,
                            line: longLine,
                            slots: ["identity"] as const,
                            tag: "[m:ada#longTerm]",
                        },
                        {
                            key: "midTerm" as const,
                            tier: "midTerm" as const,
                            line: midLine,
                            slots: ["inventory"] as const,
                            tag: "[m:ada#midTerm]",
                        },
                        {
                            key: "dynamic" as const,
                            tier: "dynamic" as const,
                            line: dynLine,
                            slots: ["currentState"] as const,
                            tag: "[m:ada#dynamic]",
                        },
                    ],
                },
            ],
        });

        // Turn 1: initial build pins longTerm + midTerm in stable.
        const turn1 = (await buildPlacedMemoryCard(charTokenizer, {
            maximum: 4000,
            useDynamicSlot: true,
            lanes: [makeLane(smallDynamic, 2000)],
        })) as PlacedMemoryCard;
        expect(turn1.type).toBe("card");
        expect(turn1.placement?.rebuilt).toBe(true);

        // Turn 2: hugeDynamic exceeds both `pages.target` (so neededDynamicCore = 0) and `remainingBudget`,
        // so fast reuse pins longTerm + midTerm and drops dynamic cleanly.
        const tightMax = turn1.stable.length + 80;
        const turn2 = (await buildPlacedMemoryCard(
            charTokenizer,
            {
                maximum: tightMax,
                useDynamicSlot: true,
                lanes: [makeLane(hugeDynamic, 200)],
            },
            { previous: turn1.placement },
        )) as PlacedMemoryCard;

        expect(turn2.type).toBe("card");
        expect(turn2.placement?.rebuilt).toBe(false);
        expect(turn2.stable).toBe(turn1.stable);
        expect(turn2.midTerm).toBeUndefined();
        expect(turn2.volatile).not.toContain("[m:ada#dynamic]");
        expect(turn2.items).toHaveLength(1);
        expect(turn2.items[0].tokens).toBe(stripCardItemTags(longLine).length);
        expect(turn2.spend.find(({ lane }) => lane === "pages")?.spent).toBe(stripCardItemTags(longLine).length);
        expect(turn2.items[0].slots?.included).toEqual(["identity"]);
        expect(turn2.items[0].slots?.included).not.toContain("currentState");
        expect(turn2.itemFragments).toEqual([[{ tag: "[m:ada#longTerm]", slots: ["identity"] }]]);
        expect(turn2.excluded.some(({ id }) => id === "ada")).toBe(false);
    });

    it("omits popped dynamic fragments from slots.included and itemFragments when final recheck trims on fast reuse", async () => {
        // Construct a tokenizer where combined volatile length adds a penalty so spendLanes admits dynamic
        // but final cardPartsTokens recheck exceeds maximum and pops ada#dynamic from included.
        const penalizingTokenizer: MemoryTokenizer = {
            tokenizeChat: async ({ content }) =>
                content.length +
                (content.includes("Related pages:") && content.includes("Ada | currentState: Watching") ? 200 : 0),
        };
        const longLine = "[m:ada#longTerm] Ada | identity: Archivist";
        const dynamicLine = "[m:ada#dynamic] Ada | currentState: Watching";
        const makeLane = () => ({
            lane: "pages" as const,
            target: 500,
            items: [
                {
                    id: "ada",
                    kind: "page" as const,
                    lane: "pages" as const,
                    reason: "onStage",
                    tier: "dynamic" as const,
                    score: 1,
                    order: 0,
                    line: "[m:ada] Ada",
                    slots: { included: ["identity", "currentState"] as ("identity" | "currentState")[] },
                    fragments: [
                        {
                            key: "longTerm" as const,
                            tier: "longTerm" as const,
                            line: longLine,
                            slots: ["identity"] as const,
                            tag: "[m:ada#longTerm]",
                        },
                        {
                            key: "dynamic" as const,
                            tier: "dynamic" as const,
                            line: dynamicLine,
                            slots: ["currentState"] as const,
                            tag: "[m:ada#dynamic]",
                        },
                    ],
                },
            ],
        });

        const turn1 = (await buildPlacedMemoryCard(charTokenizer, {
            maximum: 4000,
            useDynamicSlot: true,
            lanes: [makeLane()],
        })) as PlacedMemoryCard;

        // Maximum allows fastFrameCost + dynamicLine.length (~260), but penalizingTokenizer makes whole = +200 > max.
        const maximum =
            stripCardItemTags(turn1.stable).length +
            "Related pages:\n".length +
            stripCardItemTags(dynamicLine).length +
            20;
        const turn2 = (await buildPlacedMemoryCard(
            penalizingTokenizer,
            {
                maximum,
                useDynamicSlot: true,
                lanes: [makeLane()],
            },
            { previous: turn1.placement },
        )) as PlacedMemoryCard;

        expect(turn2.type).toBe("card");
        expect(turn2.placement?.rebuilt).toBe(false);
        expect(turn2.stable).toBe(turn1.stable);
        expect(turn2.volatile).toBe("");
        expect(turn2.items[0].tokens).toBe(stripCardItemTags(longLine).length);
        expect(turn2.spend.find(({ lane }) => lane === "pages")?.spent).toBe(stripCardItemTags(longLine).length);
        expect(turn2.items[0].slots?.included).toEqual(["identity"]);
        expect(turn2.itemFragments).toEqual([[{ tag: "[m:ada#longTerm]", slots: ["identity"] }]]);
    });

    it("preserves classic unsplit single-line character pages with no fragment tags when useDynamicSlot is false", async () => {
        const ada = fullCharacter(1, { id: "ada", title: "Ada", relationshipTargetId: "ben" });
        const ben = fullCharacter(2, { id: "ben", title: "Ben" });

        const selected = await runSelect(
            baseMessages,
            { events: [], pages: [ada, ben], threads: [], facts: [], stage: ["ada", "ben"] },
            { useDynamicSlot: false },
        );

        expect(selected.volatile).toBeNull();
        expect(selected.prefixMemory).toBe(false);
        expect(selected.itemFragments).toBeUndefined();
        expect(selected.chats[0].content).toContain("[m:ada] ");
        expect(selected.chats[0].content).toContain("[m:ben] ");
        expect(selected.chats[0].content).not.toContain("#longTerm]");
        expect(selected.chats[0].content).not.toContain("#midTerm]");
        expect(selected.chats[0].content).not.toContain("#dynamic]");
    });

    it("enforces requiredCap and maximum on split always-required characters and reuses their prefix across dynamic changes", async () => {
        const ada = fullCharacter(1, { id: "ada", title: "Ada", contextMode: "always" });

        // 1. Split always character fits and reuses stable prefix while currentState changes.
        const turn1 = await runSelect(baseMessages, {
            events: [],
            pages: [ada],
            threads: [],
            facts: [],
            stage: ["ada"],
        });
        expect(turn1.chats[0].content).toContain("[m:ada#longTerm]");
        expect(turn1.midTerm!.content).toContain("[m:ada#midTerm]");
        expect(turn1.volatile!.content).toContain("[m:ada#dynamic]");
        expect(turn1.items).toHaveLength(1);
        expect(turn1.items[0].lane).toBe("required");

        const adaMoved: MemoryPage = {
            ...ada,
            sections: ada.sections.map((s) =>
                s.heading === "currentState" ? { ...s, body: "Checking the southern rampart" } : s,
            ),
        };
        const turn2 = await runSelect(
            baseMessages,
            { events: [], pages: [adaMoved], threads: [], facts: [], stage: ["ada"] },
            { placement: { previous: turn1.placement } },
        );
        expect(turn2.placement?.rebuilt).toBe(false);
        expect(turn2.chats[0].content).toBe(turn1.chats[0].content);
        expect(turn2.volatile!.content).toContain("Checking the southern rampart");

        // 2. Exceeding requiredCap triggers memoryRequiredOverCap alert with the split character's combined token count.
        const overCap = await selectMemory(
            buildSelectionInput(baseMessages, { structured: { requiredCap: turn1.items[0].tokens - 1 } }),
            { events: [], pages: [ada], threads: [], facts: [], stage: ["ada"] },
        );
        expect(overCap).toMatchObject({ type: "alert", code: "memoryRequiredOverCap" });
        if (overCap.type === "alert") {
            expect(overCap.error).toContain(`Ada (${turn1.items[0].tokens})`);
        }

        // 3. Exceeding total maximum also triggers memoryRequiredOverCap.
        const overBudget = await selectMemory(
            buildSelectionInput(baseMessages, { memoryTokens: 120, structured: { requiredCap: 4000 } }),
            { events: [], pages: [ada], threads: [], facts: [], stage: ["ada"] },
        );
        expect(overBudget).toMatchObject({ type: "alert", code: "memoryRequiredOverCap" });

        // 4. Adding a new midTerm fragment to an always-required character immediately refreshes midTerm while keeping longTerm byte-identical.
        const adaNoMid = page("ada", {
            type: "character",
            title: "Ada",
            contextMode: "always",
            sections: [section("identity", "Archivist"), section("currentState", "At the desk")],
            relationships: [],
            entries: [],
        });
        const reqTurn1 = await runSelect(baseMessages, {
            events: [],
            pages: [adaNoMid],
            threads: [],
            facts: [],
            stage: ["ada"],
        });
        expect(reqTurn1.chats[0].content).toContain("[m:ada#longTerm]");
        expect(reqTurn1.chats[0].content).not.toContain("[m:ada#midTerm]");

        const adaWithMid: MemoryPage = {
            ...adaNoMid,
            entries: [entryOf("inventory", "inv-1", "Seal", "Wax seal of the guild")],
        };
        const reqTurn2 = await runSelect(
            baseMessages,
            { events: [], pages: [adaWithMid], threads: [], facts: [], stage: ["ada"] },
            { placement: { previous: reqTurn1.placement } },
        );
        expect(reqTurn2.placement?.rebuilt).toBe(false);
        expect(reqTurn2.placement?.longTermRebuilt).toBe(false);
        expect(reqTurn2.placement?.midTermRebuilt).toBe(false);
        expect(reqTurn2.chats[0].content).toBe(reqTurn1.chats[0].content);
        expect(reqTurn2.midTerm!.content).toContain("[m:ada#midTerm]");
        expect(reqTurn2.midTerm!.content).toContain("Wax seal of the guild");
    });

    it("gives up the old sections of always pages before it refuses them", async () => {
        const old = (id: string, title: string): MemoryPage =>
            page(id, {
                type: "character",
                title,
                contextMode: "always",
                sections: [
                    section("identity", "Archivist"),
                    section("goals", "- Key: Find the brass key"),
                    section("Notes", "Hums when nervous"),
                ],
            });
        const records = {
            events: [],
            pages: [old("ada", "Ada"), old("ben", "Ben")],
            threads: [],
            facts: [],
            stage: [],
        };
        type Selected = Awaited<ReturnType<typeof runSelect>>;
        const sent = ({ chats, midTerm, volatile }: Selected) =>
            [chats[0], midTerm, volatile].map((chat) => stripCardItemTags(chat?.content ?? "")).join("");
        const spent = ({ items }: Selected) => items.reduce((sum, { tokens }) => sum + tokens, 0);

        const whole = await runSelect(baseMessages, records);
        expect(sent(whole)).toMatch(/Archivist.*brass key.*Hums/s);
        expect(whole.excluded).toEqual([]);

        // One token over the limit of the required pages, then over the whole memory budget.
        for (const options of [
            { structured: { requiredCap: spent(whole) - 1 } },
            { memoryTokens: sent(whole).length - 1 },
        ]) {
            const lighter = await runSelect(baseMessages, records, options);
            expect(sent(lighter)).toContain("Archivist");
            expect(sent(lighter)).not.toMatch(/brass key|Hums/);
            expect(lighter.excluded).toEqual(
                ["ada", "ben"].map((id) => ({ id, kind: "page", lane: "required", reason: "budget" })),
            );
            expect(lighter.items.map(({ slots }) => slots!.omitted!.goals)).toEqual(["budget", "budget"]);

            const refused = await selectMemory(
                buildSelectionInput(baseMessages, { structured: { requiredCap: spent(lighter) - 1 } }),
                records,
            );
            expect(refused).toMatchObject({
                code: "memoryRequiredOverCap",
                error: expect.stringContaining(`need ${spent(whole)} tokens`),
            });
        }
    });

    it("preserves pinned character fragments when selection reason shifts from onStage to named", async () => {
        const ada = fullCharacter(1, { id: "ada", title: "Ada" });
        const turn1 = await runSelect(baseMessages, {
            events: [],
            pages: [ada],
            threads: [],
            facts: [],
            stage: ["ada"],
        });
        expect(turn1.items[0].reason).toBe("onStage");

        // Ada leaves the stage but is named in the latest user message -> reason shifts to "named".
        const namedMessages: Message[] = [
            ...baseMessages,
            { chatId: "m4", role: "char", data: "Quiet at the gate." },
            { chatId: "m5", role: "user", data: "Where did Ada go?" },
        ];
        const turn2 = await runSelect(
            namedMessages,
            { events: [], pages: [ada], threads: [], facts: [], stage: [] },
            { placement: { previous: turn1.placement } },
        );
        expect(turn2.placement?.rebuilt).toBe(false);
        expect(turn2.chats[0].content).toBe(turn1.chats[0].content);
        expect(turn2.items[0].reason).toBe("named");
    });

    it("handles characters with only dynamic slots, only knowledge/unaware facts, and legacy prose relationships", async () => {
        const dynamicOnly = page("dyn", {
            type: "character",
            title: "Dyn",
            sections: [section("currentState", "Pacing nervously")],
            entries: [],
            relationships: [],
        });
        const knowledgeOnly = page("ghost", {
            type: "character",
            title: "Ghost",
            sections: [],
            entries: [],
            relationships: [],
        });
        const outsider = page("outsider", {
            type: "character",
            title: "Outsider",
            sections: [section("currentState", "Far away")],
            entries: [],
            relationships: [],
        });
        const legacyRel = page("legacy", {
            type: "character",
            title: "Legacy",
            sections: [
                section("currentState", "Waiting"),
                section("relationships", "- Dyn: Old friend\n- Outsider: Stranger"),
            ],
            entries: [],
            relationships: undefined,
        });
        const secret = factOf("f-secret", "The cellar door opens at midnight", [{ pageId: "dyn", stance: "knows" }]);

        const selected = await runSelect(baseMessages, {
            events: [],
            pages: [dynamicOnly, knowledgeOnly, outsider, legacyRel],
            threads: [],
            facts: [secret],
            stage: ["dyn", "ghost", "legacy"],
        });

        // Legacy prose relationships render in the dedicated midTerm entry (filtered to on-stage cast `Dyn`, excluding `Outsider`),
        // with RULE_HEADER leading `midTerm` because no longTerm items exist.
        expect(selected.chats.some((c) => c.memo === "supaMemory")).toBe(false);
        expect(
            selected.midTerm!.content.startsWith(
                "These records are authoritative for the past, and the scene for the present; recent messages win over both.",
            ),
        ).toBe(true);
        expect(selected.midTerm!.content).toContain("[m:legacy#midTerm]");
        expect(selected.midTerm!.content).toContain("Dyn: Old friend");
        expect(selected.midTerm!.content).not.toContain("Outsider");

        // Dynamic-only and knowledge/unaware-only characters render solely in volatile with zero prefix fragments.
        expect(selected.midTerm!.content).not.toContain("[m:dyn#");
        expect(selected.midTerm!.content).not.toContain("[m:ghost#");
        expect(selected.volatile!.content).toContain("[m:dyn#dynamic]");
        expect(selected.volatile!.content).toContain(
            '[m:ghost#dynamic] Ghost | does not know: "The cellar door opens at midnight"',
        );

        const ghostIndex = selected.items.findIndex(({ id }) => id === "ghost");
        expect(ghostIndex).toBeGreaterThanOrEqual(0);
        expect(selected.items[ghostIndex].slots?.included).toEqual([]);
        expect(selected.itemFragments![ghostIndex]).toEqual([{ tag: "[m:ghost#dynamic]", slots: [] }]);
    });
});

describe("cacheDiagnostics and evaluate fragment parsing with URL-encoded IDs", () => {
    it("tracks and diffs split fragments with encoded spaces, #, :, and non-ASCII IDs in cacheDiagnostics and evaluate", () => {
        const encodedId = "char #1: 한 글";
        const longTag = itemFragmentTag({ lane: "pages", id: encodedId }, "longTerm");
        const midTag = itemFragmentTag({ lane: "pages", id: encodedId }, "midTerm");
        const dynTag = itemFragmentTag({ lane: "pages", id: encodedId }, "dynamic");

        const manifestItem = {
            id: encodedId,
            kind: "page" as const,
            lane: "pages" as const,
            reason: "onStage",
            tokens: 150,
            verified: true,
        };

        const promptTurn1: OpenAIChat[] = [
            { role: "system", content: "Static prompt" },
            {
                role: "system",
                memo: "supaMemory",
                content: [
                    "Character profiles:",
                    `${longTag} Scout | identity: Harbor scout`,
                    "",
                    "Ongoing details:",
                    `${midTag} Scout | inventory: - Lantern: Brass`,
                ].join("\n"),
            },
            { role: "user", content: "Earlier turn" },
            {
                role: "system",
                memo: "supaMemory",
                content: `Related pages:\n${dynTag} Scout | currentState: At the north gate | does not know: "Secret passage"`,
            },
            { role: "user", content: "Latest user message" },
        ];
        const promptTurn2: OpenAIChat[] = [
            ...promptTurn1.slice(0, 3),
            {
                role: "system",
                memo: "supaMemory",
                content: `Related pages:\n${dynTag} Scout | currentState: At the south bridge | does not know: "Secret passage"`,
            },
            promptTurn1[4],
        ];

        const tracked1 = extractTaggedMemoryItems(promptTurn1, [manifestItem]);
        const tracked2 = extractTaggedMemoryItems(promptTurn2, [manifestItem]);

        expect(tracked1).toHaveLength(3);
        expect(tracked1.map(({ id, fragment, part }) => ({ id, fragment, part }))).toEqual([
            { id: encodedId, fragment: "longTerm", part: "prefix" },
            { id: encodedId, fragment: "midTerm", part: "prefix" },
            { id: encodedId, fragment: "dynamic", part: "volatile" },
        ]);
        expect(tracked1.reduce((sum, item) => sum + item.tokens, 0)).toBe(150);

        const diff = compareMemoryItems(tracked1, tracked2);
        expect(diff.counts.unchanged).toBe(2);
        expect(diff.counts.content_changed).toBe(1);
        expect(diff.items.find(({ fragment }) => fragment === "longTerm")?.category).toBe("unchanged");
        expect(diff.items.find(({ fragment }) => fragment === "midTerm")?.category).toBe("unchanged");
        expect(diff.items.find(({ fragment }) => fragment === "dynamic")?.category).toBe("content_changed");

        // Evaluate knowledge boundary probe across split lines with the same URL-encoded page id.
        const scoutPage = page(encodedId, { type: "character", title: "Scout" });
        const cardText = `${promptTurn1[1].content}\n\n${promptTurn1[3].content}`;
        const score = scoreProbe(
            {
                id: "k1",
                kind: "knowledge",
                query: "Does Scout know about the secret passage?",
                needed: ["page:Scout"],
                forbidden: [],
                distractors: [],
                mirrors: [],
                boundary: { page: "page:Scout", fact: "Secret passage" },
                note: "Encoded page id boundary check",
            },
            { items: [manifestItem], cardText },
            { events: [], pages: [scoutPage], threads: [] },
        );
        expect(score.pass).toBe(true);
        expect(score.boundary).toMatchObject({
            lineFound: true,
            inUnaware: true,
            elsewhere: false,
            pass: true,
        });

        // If the secret leaked into the longTerm fragment, scoreProbe must fail the boundary check.
        const leakedCardText = `${promptTurn1[1].content} Secret passage\n\n${promptTurn1[3].content}`;
        const leakedScore = scoreProbe(
            {
                id: "k2",
                kind: "knowledge",
                query: "Does Scout know about the secret passage?",
                needed: ["page:Scout"],
                forbidden: [],
                distractors: [],
                mirrors: [],
                boundary: { page: "page:Scout", fact: "Secret passage" },
                note: "Encoded page id leak check",
            },
            { items: [manifestItem], cardText: leakedCardText },
            { events: [], pages: [scoutPage], threads: [] },
        );
        expect(leakedScore.pass).toBe(false);
        expect(leakedScore.boundary).toMatchObject({
            lineFound: true,
            inUnaware: true,
            elsewhere: true,
            pass: false,
        });
    });
});

describe("required cap accounting for split character pages with real ChatTokenCounter", () => {
    it("allows ten always UUID characters within requiredCap 1500 without counting tracking tags or repeated message framing, while still refusing genuine over-cap before embedding", async () => {
        const tokenizers = createTokenizers({ rootDir: process.cwd() });
        const claudeCounter = new ChatTokenCounter(3, "noName", {
            count: (text) => tokenizers.count("claude", text),
            supportsInlayImage: () => true,
            mainModel: () => resolveModelInfo("claude-sonnet-4-5"),
            gptVisionQuality: () => "high",
        });

        const makeAlwaysTen = (repeatCount: number): MemoryPage[] =>
            Array.from({ length: 10 }, (_, i) =>
                page(`abcd1234-4321-4213-a222-12345678900${i}`, {
                    type: "character",
                    title: `Character ${i}`,
                    contextMode: "always",
                    sections: [
                        section("identity", "Archivist" + " test".repeat(repeatCount)),
                        section("currentState", "Walking home"),
                    ],
                    entries: [entryOf("goals", "goal", "find", "Find the lost map", { pinned: true })],
                }),
            );

        const messages: Message[] = [{ role: "user", data: "Hi", chatId: "u1" }];
        const chats: OpenAIChat[] = [{ role: "user", content: "Hi", memo: "u1" }];
        const hiTokens = await claudeCounter.tokenizeChat(chats[0]);

        const runSelect = async (pages: MemoryPage[], requiredCap: number, onEmbed?: () => void) => {
            const { host } = harness(() => {
                onEmbed?.();
                return [1, 0];
            });
            const preset = createHypaV3Preset(
                "Structured",
                {
                    budgetMode: "tokens",
                    memoryBudgetTokens: 50000,
                    structured: {
                        requiredCap,
                        useDynamicSlot: true,
                    },
                },
                "structured-required-cap-split-test",
            );
            return selectMemory(
                {
                    host: { ...host, db: { ...host.db, maxResponse: 400 } },
                    settings: preset.settings,
                    tokenizer: claudeCounter,
                    chats,
                    historyStart: 0,
                    entries: readEntries(chats, messages),
                    messages,
                    currentTokens: hiTokens,
                    maxContextTokens: 131072,
                    continueMessageId: undefined,
                    tooMuchToken: "too much",
                },
                { pages, events: [], facts: [], threads: [], stage: [] },
            );
        };

        // 1. Exact reproduction case: 10 always UUID characters with 60 repeats fit comfortably under requiredCap 1500.
        const fit = await runSelect(makeAlwaysTen(60), 1500);
        expect(fit.type).toBe("selected");
        if (fit.type === "selected") {
            expect(fit.items).toHaveLength(10);
            const requiredSpent = fit.lanes.find((l) => l.lane === "required")?.spent ?? 0;
            expect(requiredSpent).toBeLessThanOrEqual(1500);
            expect(requiredSpent).toBeGreaterThan(700);
        }

        // 2. Genuine over-cap case: must refuse with memoryRequiredOverCap BEFORE running any embeddings,
        // returning per-page token costs without raising the default cap.
        let embedCalls = 0;
        const over = await runSelect(makeAlwaysTen(220), 1500, () => {
            embedCalls++;
        });
        expect(over.type).toBe("alert");
        if (over.type === "alert") {
            expect(over.code).toBe("memoryRequiredOverCap");
        }
        expect(embedCalls).toBe(0);
    });
});

describe("committed character longTerm retention, delta staging, live invalidation, and compaction eviction", () => {
    async function selectWithVectors(
        messages: Message[],
        records: Parameters<typeof selectMemory>[1],
        vectorOf: (text: string) => number[],
        options: Parameters<typeof buildSelectionInput>[1] = {},
    ) {
        const { host } = harness(vectorOf);
        const baseInput = buildSelectionInput(messages, options);
        const result = await selectMemory(
            { ...baseInput, host: { ...host, db: { ...host.db, maxResponse: 0 } } },
            records,
        );
        if (result.type !== "selected") {
            throw new Error(`Expected selected memory, got ${result.type}: ${result.error}`);
        }
        return result;
    }

    it("retains committed off-stage characters and inactive abilities verbatim in stable without duplicate exclusions", async () => {
        const ada = page("ada", {
            type: "character",
            title: "Ada",
            sections: [section("identity", "Harbor locksmith"), section("currentState", "Inspecting the lock")],
            entries: [
                entryOf("abilities", "ab-lock", "Lockpicking", "Opens warded locks cleanly", { pinned: false }),
                entryOf("inventory", "inv-pick", "Picks", "Steel tension wrench", { pinned: true }),
            ],
        });
        const ben = page("ben", {
            type: "character",
            title: "Ben",
            sections: [section("identity", "Pier watchman"), section("currentState", "Holding the lantern")],
            entries: [],
        });
        // Orthogonal vectors so only label mentions and onStage qualify identity/abilities.
        const orthogonal = (text: string) => (text.includes(": ") ? [0, 1] : [1, 0]);

        // Turn 1: Ada and Ben are on stage; user mentions "Lockpicking", committing Ada's identity + ab-lock and Ben's identity.
        const turn1Messages: Message[] = [
            { chatId: "m1", role: "user", data: "Can Ada use Lockpicking on the pier gate?" },
        ];
        const turn1 = await selectWithVectors(
            turn1Messages,
            { events: [], pages: [ada, ben], threads: [], facts: [], stage: ["ada", "ben"] },
            orthogonal,
            { placement: { now: 1_000_000 } },
        );
        expect(turn1.placement?.rebuilt).toBe(true);
        expect(turn1.chats[0].content).toContain(
            "[m:ada#longTerm] Ada | identity: Harbor locksmith | abilities: - Lockpicking: Opens warded locks cleanly",
        );
        expect(turn1.chats[0].content).toContain("[m:ben#longTerm] Ben | identity: Pier watchman");
        expect(turn1.placement?.prefixItems.find((item) => item.id === "ada")?.characterLongTerm).toEqual({
            identity: true,
            abilityIds: ["ab-lock"],
        });

        // Turn 2: Ben leaves stage (completely unmentioned); Ada stays on stage but "Lockpicking" is no longer in recent messages.
        const turn2Messages: Message[] = Array.from({ length: 9 }, (_, i) => ({
            chatId: `t2-${i}`,
            role: i % 2 === 0 ? ("user" as const) : ("char" as const),
            data: "The tide rolls past the quiet seawall.",
        }));
        const turn2 = await selectWithVectors(
            turn2Messages,
            { events: [], pages: [ada, ben], threads: [], facts: [], stage: ["ada"] },
            orthogonal,
            { placement: { previous: turn1.placement, now: 1_010_000 } },
        );
        expect(turn2.placement?.rebuilt).toBe(false);
        expect(turn2.chats[0].content).toBe(turn1.chats[0].content);
        expect(turn2.midTerm?.content).not.toContain("ben");
        expect(turn2.volatile?.content).not.toContain("ben");
        // Both Ada (on-stage with inactive ability retained) and Ben (off-stage retained) appear in items with valid non-overlapping slots.
        const ada2 = turn2.items.find(({ id }) => id === "ada")!;
        expect(ada2.slots?.included).toEqual(["identity", "currentState", "abilities", "inventory"]);
        expect(ada2.slots?.omitted?.abilities).toBeUndefined();
        expect(ada2.slots?.omitted?.identity).toBeUndefined();
        const ben2 = turn2.items.find(({ id }) => id === "ben")!;
        expect(ben2.slots).toEqual({ included: ["identity"] });
        expect(turn2.excluded.some(({ id }) => id === "ben")).toBe(false);
        expect(turn2.excluded.some(({ id }) => id === "ada")).toBe(false);
    });

    it("stages newly matched abilities and newly gained identity into volatile with #longTermStaged and merges them on rebuild", async () => {
        const ada = page("ada", {
            type: "character",
            title: "Ada",
            sections: [section("identity", "Harbor locksmith"), section("currentState", "At the sluice gate")],
            entries: [
                entryOf("abilities", "ab-lock", "Lockpicking", "Opens warded locks cleanly", { pinned: false }),
                entryOf("abilities", "ab-climb", "Rigging", "Climbs wet masts effortlessly", { pinned: false }),
            ],
        });
        const ben = page("ben", {
            type: "character",
            title: "Ben",
            sections: [section("identity", "Dockside navigator"), section("currentState", "Checking charts")],
            entries: [entryOf("abilities", "ab-chart", "Cartography", "Reads faded coastal charts", { pinned: false })],
        });
        const orthogonal = (text: string) => (text.includes(": ") ? [0, 1] : [1, 0]);

        // Turn 1: Ada is onStage with identity only (no ability mentioned); Ben is off-stage named with Cartography only (identity unmatched).
        const t1Messages: Message[] = [{ chatId: "m1", role: "user", data: "Ask Ben about Cartography before dusk." }];
        const t1 = await selectWithVectors(
            t1Messages,
            { events: [], pages: [ada, ben], threads: [], facts: [], stage: ["ada"] },
            orthogonal,
            { placement: { now: 1_000_000, policy: { prefixFlushItems: 4 } } },
        );
        expect(t1.placement?.rebuilt).toBe(true);
        expect(t1.chats[0].content).toContain("[m:ada#longTerm] Ada | identity: Harbor locksmith");
        expect(t1.chats[0].content).not.toContain("Lockpicking");
        expect(t1.chats[0].content).toContain(
            "[m:ben#longTerm] Ben | abilities: - Cartography: Reads faded coastal charts",
        );
        expect(t1.chats[0].content).not.toContain("Dockside navigator");
        expect(t1.placement?.prefixItems.find((item) => item.id === "ada")?.characterLongTerm).toEqual({
            identity: true,
            abilityIds: [],
        });
        expect(t1.placement?.prefixItems.find((item) => item.id === "ben")?.characterLongTerm).toEqual({
            identity: false,
            abilityIds: ["ab-chart"],
        });

        // Turn 2: Ada newly matches Lockpicking AND Ben steps onStage (gaining identity) -> both deltas stage into volatile while stable stays byte-identical!
        const t2Messages: Message[] = [
            { chatId: "m2", role: "user", data: "Use Lockpicking now while everyone gathers." },
        ];
        const t2 = await selectWithVectors(
            t2Messages,
            { events: [], pages: [ada, ben], threads: [], facts: [], stage: ["ada", "ben"] },
            orthogonal,
            { placement: { previous: t1.placement, now: 1_010_000, policy: { prefixFlushItems: 4 } } },
        );
        expect(t2.placement?.rebuilt).toBe(false);
        expect(t2.chats[0].content).toBe(t1.chats[0].content);
        expect(t2.volatile?.content).toContain(
            "[m:ada#longTermStaged] Ada | abilities: - Lockpicking: Opens warded locks cleanly",
        );
        expect(t2.volatile?.content).not.toContain("[m:ada#longTermStaged] Ada | identity:");
        expect(t2.volatile?.content).toContain("[m:ben#longTermStaged] Ben | identity: Dockside navigator");
        expect(t2.volatile?.content).not.toContain("Cartography");
        expect(t2.stagedLongTermTags).toEqual(["[m:ada#longTermStaged]", "[m:ben#longTermStaged]"]);

        const adaIdx2 = t2.items.findIndex(({ id }) => id === "ada");
        const benIdx2 = t2.items.findIndex(({ id }) => id === "ben");
        expect(t2.items[adaIdx2].slots?.included).toEqual(["identity", "currentState", "abilities"]);
        expect(t2.items[adaIdx2].slots?.omitted?.identity).toBeUndefined();
        expect(t2.items[adaIdx2].slots?.omitted?.abilities).toBeUndefined();
        expect(t2.itemFragments![adaIdx2]).toEqual(
            expect.arrayContaining([
                { tag: "[m:ada#longTerm]", slots: ["identity"] },
                { tag: "[m:ada#dynamic]", slots: ["currentState"] },
                { tag: "[m:ada#longTermStaged]", slots: ["abilities"] },
            ]),
        );
        expect(t2.items[benIdx2].slots?.included).toEqual(["identity", "currentState", "abilities"]);
        expect(t2.items[benIdx2].slots?.omitted?.identity).toBeUndefined();
        expect(t2.items[benIdx2].slots?.omitted?.abilities).toBeUndefined();
        expect(t2.itemFragments![benIdx2]).toEqual(
            expect.arrayContaining([
                { tag: "[m:ben#longTerm]", slots: ["abilities"] },
                { tag: "[m:ben#dynamic]", slots: ["currentState"] },
                { tag: "[m:ben#longTermStaged]", slots: ["identity"] },
            ]),
        );

        // Turn 3: Staged deltas count toward prefixFlushItems=2 -> triggers longTerm_flush and promotes into single #longTerm lines!
        // Note: Ben's Cartography is no longer mentioned, so rebuild cleanly evicts inactive Cartography while promoting Ben's identity.
        const t3 = await selectWithVectors(
            t2Messages,
            { events: [], pages: [ada, ben], threads: [], facts: [], stage: ["ada", "ben"] },
            orthogonal,
            { placement: { previous: t2.placement, now: 1_020_000, policy: { prefixFlushItems: 2 } } },
        );
        expect(t3.placement?.rebuilt).toBe(true);
        expect(t3.placement?.rebuildReason).toBe("longTerm_flush");
        expect(t3.chats[0].content).toContain(
            "[m:ada#longTerm] Ada | identity: Harbor locksmith | abilities: - Lockpicking: Opens warded locks cleanly",
        );
        expect(t3.chats[0].content).toContain("[m:ben#longTerm] Ben | identity: Dockside navigator");
        expect(t3.chats[0].content).not.toContain("Cartography");
        expect(t3.volatile?.content).not.toContain("#longTermStaged");
        expect(t3.stagedLongTermTags).toBeUndefined();

        // Turn 4: Ada already has ab-lock committed; now Rigging matches while Lockpicking stops matching ->
        // stable keeps ab-lock, volatile stages ONLY ab-climb, and slots.included has no duplicate "abilities".
        const t4Messages: Message[] = [{ chatId: "m4", role: "user", data: "Use Rigging to reach the crow's nest." }];
        const t4 = await selectWithVectors(
            t4Messages,
            { events: [], pages: [ada, ben], threads: [], facts: [], stage: ["ada", "ben"] },
            orthogonal,
            { placement: { previous: t3.placement, now: 1_030_000, policy: { prefixFlushItems: 4 } } },
        );
        expect(t4.placement?.rebuilt).toBe(false);
        expect(t4.chats[0].content).toBe(t3.chats[0].content);
        expect(t4.volatile?.content).toContain(
            "[m:ada#longTermStaged] Ada | abilities: - Rigging: Climbs wet masts effortlessly",
        );
        expect(t4.volatile?.content).not.toContain("Lockpicking");
        const ada4 = t4.items.find(({ id }) => id === "ada")!;
        expect(ada4.slots?.included).toEqual(["identity", "currentState", "abilities"]);
    });

    it("immediately invalidates retained longTerm with zero stale leaks on edits, suppressions, deletions, mode flips, or pages target zero", async () => {
        const guild = page("guild", {
            type: "faction",
            title: "Harbor Guild",
            sections: [section("overview", "Guild")],
        });
        const ada = page("ada", {
            type: "character",
            title: "Ada",
            sections: [section("identity", "Harbor locksmith")],
            entries: [
                entryOf("abilities", "ab-lock", "Lockpicking", "Opens warded locks cleanly", {
                    pinned: false,
                    targetPageId: "guild",
                }),
            ],
        });
        const orthogonal = (text: string) => (text.includes(": ") ? [0, 1] : [1, 0]);
        const t1Messages: Message[] = [{ chatId: "m1", role: "user", data: "Use Lockpicking now." }];
        const baseline = await selectWithVectors(
            t1Messages,
            { events: [], pages: [ada, guild], threads: [], facts: [], stage: ["ada"] },
            orthogonal,
            { placement: { now: 1_000_000 } },
        );
        expect(baseline.chats[0].content).toContain(
            "[m:ada#longTerm] Ada | identity: Harbor locksmith | abilities: - Lockpicking (Harbor Guild): Opens warded locks cleanly",
        );

        // Off-stage message so Ada is only retained through live verification.
        const quietMessages: Message[] = [{ chatId: "m2", role: "user", data: "Rain falls on the empty pier." }];
        const cases: {
            name: string;
            pages: MemoryPage[];
            stage?: string[];
            structured?: Record<string, unknown>;
            forbidden: string;
            expectedLane?: "required" | "pages";
        }[] = [
            {
                name: "identity edit",
                pages: [{ ...ada, sections: [section("identity", "Retired clockmaker")] }, guild],
                forbidden: "Harbor locksmith",
            },
            {
                name: "identity suppression",
                pages: [
                    { ...ada, sections: [{ ...section("identity", "Harbor locksmith"), suppressed: true }] },
                    guild,
                ],
                forbidden: "Harbor locksmith",
            },
            {
                name: "committed ability edit",
                pages: [
                    {
                        ...ada,
                        entries: [{ ...ada.entries![0], text: "Picks simple latches" }],
                    },
                    guild,
                ],
                forbidden: "Opens warded locks cleanly",
            },
            {
                name: "committed ability suppression",
                pages: [
                    {
                        ...ada,
                        entries: [{ ...ada.entries![0], suppressed: true }],
                    },
                    guild,
                ],
                forbidden: "Opens warded locks cleanly",
            },
            {
                name: "committed ability deletion",
                pages: [{ ...ada, entries: [] }, guild],
                forbidden: "Opens warded locks cleanly",
            },
            {
                name: "committed ability target page set to never",
                pages: [ada, { ...guild, contextMode: "never" }],
                forbidden: "Harbor Guild",
            },
            {
                name: "page deleted",
                pages: [guild],
                forbidden: "Harbor locksmith",
            },
            {
                name: "page set to never",
                pages: [{ ...ada, contextMode: "never" }, guild],
                forbidden: "Harbor locksmith",
            },
            {
                name: "page promoted to always",
                pages: [{ ...ada, contextMode: "always" }, guild],
                forbidden: "Character profiles:",
                expectedLane: "required",
            },
            {
                name: "pages target set to zero",
                pages: [ada, guild],
                structured: { laneTargets: { flow: 0, pages: 0, events: 0, evidence: 0, threads: 0 } },
                forbidden: "Harbor locksmith",
            },
        ];

        for (const testCase of cases) {
            const next = await selectWithVectors(
                quietMessages,
                { events: [], pages: testCase.pages, threads: [], facts: [], stage: testCase.stage ?? [] },
                orthogonal,
                {
                    placement: { previous: baseline.placement, now: 1_010_000 },
                    ...(testCase.structured ? { structured: testCase.structured } : {}),
                },
            );
            expect(next.placement?.rebuilt, testCase.name).toBe(true);
            expect(next.placement?.rebuildReason, testCase.name).toBe("longTerm_changed");
            const combined = [
                next.chats[0]?.memo === "supaMemory" ? next.chats[0].content : "",
                next.midTerm?.content ?? "",
                next.volatile?.content ?? "",
            ].join("\n");
            expect(combined, testCase.name).not.toContain(testCase.forbidden);
            if (testCase.expectedLane === "required") {
                expect(next.items.find(({ id }) => id === "ada")?.lane, testCase.name).toBe("required");
            }
        }
    });

    it("evicts retained off-stage characters cleanly on ttl_expired, longTerm_flush, budget_pressure, and forceRebuild", async () => {
        const ada = page("ada", {
            type: "character",
            title: "Ada",
            sections: [
                section("identity", "Harbor locksmith " + "detailed dossier ".repeat(8)),
                section("currentState", "On watch"),
            ],
            entries: [],
        });
        const ben = page("ben", {
            type: "character",
            title: "Ben",
            sections: [section("identity", "Pier watchman"), section("currentState", "Holding lantern")],
            entries: [],
        });
        const cora = page("cora", {
            type: "character",
            title: "Cora",
            sections: [section("identity", "Lighthouse keeper"), section("currentState", "Trimming wick")],
            entries: [],
        });
        const orthogonal = (text: string) => (text.includes(": ") ? [0, 1] : [1, 0]);
        const quietMessages: Message[] = [{ chatId: "m1", role: "user", data: "Quiet watch at the pier." }];

        const t1 = await selectWithVectors(
            quietMessages,
            { events: [], pages: [ada, ben], threads: [], facts: [], stage: ["ada", "ben"] },
            orthogonal,
            { placement: { now: 1_000_000, policy: { estimatedCacheTtlMs: 60_000, prefixFlushItems: 2 } } },
        );
        expect(t1.chats[0].content).toContain("[m:ada#longTerm]");

        // Confirm Ada is retained when off-stage before compaction.
        const retained = await selectWithVectors(
            quietMessages,
            { events: [], pages: [ada, ben], threads: [], facts: [], stage: ["ben"] },
            orthogonal,
            {
                placement: {
                    previous: t1.placement,
                    now: 1_010_000,
                    policy: { estimatedCacheTtlMs: 60_000, prefixFlushItems: 2 },
                },
            },
        );
        expect(retained.placement?.rebuilt).toBe(false);
        expect(retained.chats[0].content).toContain("[m:ada#longTerm]");

        // 1. ttl_expired evicts off-stage Ada.
        const onTtl = await selectWithVectors(
            quietMessages,
            { events: [], pages: [ada, ben], threads: [], facts: [], stage: ["ben"] },
            orthogonal,
            {
                placement: {
                    previous: retained.placement,
                    now: 1_010_000 + 60_001,
                    policy: { estimatedCacheTtlMs: 60_000, prefixFlushItems: 2 },
                },
            },
        );
        expect(onTtl.placement?.rebuilt).toBe(true);
        expect(onTtl.placement?.rebuildReason).toBe("ttl_expired");
        expect(onTtl.chats[0].content).not.toContain("[m:ada#longTerm]");
        expect(onTtl.items.some(({ id }) => id === "ada")).toBe(false);

        // 2. longTerm_flush (Cora arrives, prefixFlushItems: 1) evicts off-stage Ada.
        const onFlush = await selectWithVectors(
            quietMessages,
            { events: [], pages: [ada, ben, cora], threads: [], facts: [], stage: ["ben", "cora"] },
            orthogonal,
            {
                placement: {
                    previous: retained.placement,
                    now: 1_020_000,
                    policy: { estimatedCacheTtlMs: 60_000, prefixFlushItems: 1 },
                },
            },
        );
        expect(onFlush.placement?.rebuilt).toBe(true);
        expect(onFlush.placement?.rebuildReason).toBe("longTerm_flush");
        expect(onFlush.chats[0].content).not.toContain("[m:ada#longTerm]");
        expect(onFlush.chats[0].content).toContain("[m:cora#longTerm]");

        // 3. budget_pressure evicts off-stage Ada when remaining budget cannot fit Ben's dynamic core alongside pinned Ada.
        const onBudget = await selectWithVectors(
            quietMessages,
            { events: [], pages: [ada, ben], threads: [], facts: [], stage: ["ben"] },
            orthogonal,
            {
                memoryTokens: stripCardItemTags(retained.chats[0].content).length + 30,
                structured: { laneTargets: { flow: 0, pages: 400, events: 0, evidence: 0, threads: 0 } },
                placement: {
                    previous: retained.placement,
                    now: 1_020_000,
                    policy: { estimatedCacheTtlMs: 60_000, prefixFlushItems: 5 },
                },
            },
        );
        expect(onBudget.placement?.rebuilt).toBe(true);
        expect(onBudget.placement?.rebuildReason).toBe("budget_pressure");
        expect(onBudget.chats[0].content).not.toContain("[m:ada#longTerm]");
        expect(onBudget.chats[0].content).toContain("[m:ben#longTerm]");

        // 4. forceRebuild evicts off-stage Ada.
        const onForce = await selectWithVectors(
            quietMessages,
            { events: [], pages: [ada, ben], threads: [], facts: [], stage: ["ben"] },
            orthogonal,
            {
                placement: {
                    previous: retained.placement,
                    now: 1_020_000,
                    forceRebuild: true,
                    policy: { estimatedCacheTtlMs: 60_000, prefixFlushItems: 5 },
                },
            },
        );
        expect(onForce.placement?.rebuilt).toBe(true);
        expect(onForce.placement?.rebuildReason).toBe("forced");
        expect(onForce.chats[0].content).not.toContain("[m:ada#longTerm]");
    });
});
