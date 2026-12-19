// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import type { loreBook } from "../../../shared/database.ts";
import { activateLore } from "../../../shared/lore/activation.ts";
import type { OpenAIChat } from "../../../shared/openai.ts";
import type { PromptItem } from "../../../shared/prompt.ts";
import type { MemoryEvent, MemoryPage, MemoryThread } from "../../../shared/structuredMemory.ts";
import { messageSourceHash } from "../data/memoryStore.ts";
import { assemblePrompt } from "../prompt/assemble.ts";
import type { LoreSnapshot } from "../prompt/lorePlacement.ts";
import type { MemoryHost } from "../prompt/memory/host.ts";
import type { PlacementPolicy, PlacementSnapshot } from "../prompt/memory/structured/placementState.ts";
import { contextAssembly, countPromptTokens, type Entry } from "./assembleHarness.ts";
import { createNodeCbsEvaluator } from "./cbsHost.ts";
import { memoryRecords } from "./memoryFixtures.ts";

afterEach(() => vi.restoreAllMocks());

const loreCard: PromptItem = { type: "lorebook" };
const memoryCard: PromptItem = { type: "memory" };
const beforeLast: PromptItem = { type: "chat", rangeStart: 0, rangeEnd: -1 };
const dynamic: PromptItem = { type: "dynamic" };
const last: PromptItem = { type: "chat", rangeStart: -1, rangeEnd: "end" };
// Use user role on divider notes so `pushPrompts` keeps lorebook and memory in distinct prompt entries.
const prefixNote: PromptItem = { type: "plain", role: "user", type2: "normal", text: "{{getvar::season}}" };
const betweenNote: PromptItem = { type: "plain", role: "user", type2: "normal", text: "{{getvar::mood}}" };

function loreEntry(content: string, fields: Partial<loreBook> = {}): loreBook {
    return {
        key: "fog",
        secondkey: "",
        comment: "",
        mode: "normal",
        alwaysActive: false,
        selective: false,
        insertorder: 100,
        content,
        ...fields,
    };
}

function charPage(
    id: string,
    title: string,
    identity: string,
    contextMode: MemoryPage["contextMode"] = "auto",
): MemoryPage {
    const [base] = memoryRecords([id], "placeholder").pages;
    return {
        ...base,
        type: "character",
        title,
        contextMode,
        sections: [{ ...base.sections[0], heading: "identity", body: identity }],
        relationships: [],
        entries: [],
    };
}

function settledEvent(
    id: string,
    summary: string,
    messages: readonly Entry[],
    sourceIds: readonly string[],
    fields: Partial<MemoryEvent> = {},
): MemoryEvent {
    const byId = new Map(
        messages.map((message, index) => [
            message.chatId,
            { message: { ...message, role: message.role ?? "user" }, index },
        ]),
    );
    return {
        ...memoryRecords([id], summary).events[0],
        title: id,
        summary,
        createdRevision: 1,
        sources: sourceIds.map((messageId) => {
            const entry = byId.get(messageId)!;
            return { messageId, index: entry.index, hash: messageSourceHash(entry.message) };
        }),
        ...fields,
    };
}

function makeHarness(arg: {
    template: PromptItem[];
    lore: loreBook[];
    pages?: MemoryPage[];
    events?: MemoryEvent[];
    threads?: MemoryThread[];
    messages?: Entry[];
    policy?: Partial<PlacementPolicy>;
    ttlMs?: number;
    maxContext?: number;
    windowTurns?: number;
    stage?: string[];
}) {
    const messages: Entry[] = arg.messages ?? [
        { chatId: "u1", role: "user", data: "m1" },
        { chatId: "a1", role: "char", data: "r1" },
        { chatId: "u2", role: "user", data: "fog" },
    ];
    let pages = arg.pages ?? [];
    let events = arg.events ?? [];
    let threads = arg.threads ?? [];
    let stage = arg.stage ?? [];
    let loreEntries = arg.lore;
    const ttlMs = arg.ttlMs ?? 300_000;
    const policy: Partial<PlacementPolicy> = {
        estimatedCacheTtlMs: ttlMs,
        prefixFlushItems: 8,
        prefixFlushTokens: 1200,
        ...arg.policy,
    };

    const { host, chat } = contextAssembly({
        messages,
        template: arg.template,
        promptSettings: { loreCacheMode: "snapshot" },
        maxContext: arg.maxContext ?? 8000,
        hypaV3: true,
        db: { memoryAlgorithmType: "structuredMemory" },
        embeddings: { db: {}, redact: (text: string) => text } as unknown as MemoryHost["embeddings"],
    });
    const preset = host.db.hypaV3Presets[0];
    preset.settings.memoryTokensRatio = 0.4;
    preset.settings.structured = {
        ...(preset.settings.structured ?? {}),
        windowTurns: arg.windowTurns ?? 1,
        flowKeyLineEvents: 0,
        laneSplit: "manual",
        laneTargets: {
            flow: 1200,
            pages: 1200,
            events: 0,
            evidence: 0,
            threads: 400,
        },
    };
    chat.scriptstate = { $season: "Fall", $mood: "Calm" };
    const persona = { id: "p", name: "Ari", icon: "", personaPrompt: "" };
    chat.bindedPersona = persona.id;
    host.db.personas = [persona];
    host.db.characters = [{ ...host.owner, chats: [chat], chatPage: 0 }];
    host.parse = createNodeCbsEvaluator(host.db, { selectedCharID: 0 }).risuChatParser;

    const vars = new Map<string, string>();
    host.activateLore = (settings) =>
        activateLore(
            {
                character: { name: host.owner.name, globalLore: loreEntries },
                chat,
                moduleLorebooks: [],
                loreBookDepth: 1,
                loreBookToken: 1000,
                userName: persona.name,
                ...settings,
            },
            {
                findCharacterName: (id) => host.findCharacter(id).name,
                parseCBS: host.parse,
                tokenize: host.memory.tokenize,
                getChatVar: (key) => vars.get(key) ?? "null",
                setChatVar: (key, value) => void vars.set(key, value),
                pickHashRand: (seed, text) => seed + text.length,
                testRegex: (pattern, flags, text) => new RegExp(pattern, flags).test(text),
            },
        );

    const baseStructured = host.memoryJob.structuredMemory;
    let previousLore: LoreSnapshot | undefined;
    let previousMemory: PlacementSnapshot | undefined;
    let now = 1_000_000;

    async function send(
        lastText: string,
        opts: {
            elapsed?: number;
            loreTtlMs?: number;
            memoryForceRebuild?: boolean;
            memoryTtlMs?: number;
            skipCommit?: boolean;
        } = {},
    ) {
        chat.message.at(-1)!.data = lastText;
        now += opts.elapsed ?? 1000;
        host.lorePlacement = { previous: previousLore, now, ttlMs: opts.loreTtlMs ?? ttlMs };
        host.memoryJob.structuredMemory = {
            ...baseStructured,
            records: () => ({
                ...baseStructured.records(),
                pages,
                events,
                threads,
                stage,
            }),
            placement: {
                previous: previousMemory,
                now,
                policy: opts.memoryTtlMs !== undefined ? { ...policy, estimatedCacheTtlMs: opts.memoryTtlMs } : policy,
                ...(opts.memoryForceRebuild ? { forceRebuild: true } : {}),
            },
        };
        const result = await assemblePrompt(host, {
            chatAdditonalTokens: 3,
            continue: false,
            generationId: "coord",
            stageTimings: { stage1Duration: 0, stage2Duration: 0 },
            stopOverLoreBudget: true,
        });
        if (result.type !== "prompt") throw new Error(JSON.stringify(result));
        if (!opts.skipCommit) {
            if (result.lorePlacement) previousLore = { ...result.lorePlacement, committedAt: now };
            if (result.memoryPlacement) previousMemory = { ...result.memoryPlacement, committedAt: now };
        }
        const report = result.generationInfo.context!;
        expect(report.input).toBe(await countPromptTokens(host.tokenizer, result.formated));
        return {
            formated: result.formated,
            texts: result.formated.map((m) => m.content),
            loreCache: report.lore.cache,
            memoryPlacement: report.memory?.placement,
            memorySnapshot: result.memoryPlacement,
            loreSnapshot: result.lorePlacement,
        };
    }

    return {
        chat,
        host,
        send,
        setLore(next: loreBook[]) {
            loreEntries = next;
        },
        setPages(next: MemoryPage[]) {
            pages = next;
        },
        setEvents(next: MemoryEvent[]) {
            events = next;
        },
        setThreads(next: MemoryThread[]) {
            threads = next;
        },
        setStage(next: string[]) {
            stage = next;
        },
        setLaneTargets(targets: { flow: number; pages: number; events: number; evidence: number; threads: number }) {
            preset.settings.structured!.laneTargets = targets;
        },
    };
}

function prefixBeforeDynamic(formated: readonly OpenAIChat[], marker: string): OpenAIChat[] {
    const index = formated.findIndex((entry) => entry.content.includes(marker));
    return index === -1 ? [...formated] : formated.slice(0, index);
}

describe("lorebook and structured memory placement coordination", () => {
    describe("lorebook -> longTerm order", () => {
        const template = [prefixNote, loreCard, memoryCard, beforeLast, dynamic, last];

        it("promotes pending longTerm items on lorebook change without shrinking timeline or purging rawBuffer", async () => {
            const messages: Entry[] = [
                { chatId: "u1", role: "user", data: "first" },
                { chatId: "a1", role: "char", data: "reply1" },
                { chatId: "u2", role: "user", data: "second" },
                { chatId: "a2", role: "char", data: "reply2" },
                { chatId: "u3", role: "user", data: "third" },
                { chatId: "a3", role: "char", data: "reply3" },
                { chatId: "u4", role: "user", data: "fourth" },
                { chatId: "a4", role: "char", data: "reply4" },
                { chatId: "u5", role: "user", data: "fog" },
            ];
            const e1 = settledEvent("e1", "Dock opened", messages, ["u1"]);
            const e2 = settledEvent("e2", "Lantern lit", messages, ["a1"]);
            const e3 = settledEvent("e3", "Bell rang", messages, ["u2"]);
            const e4 = settledEvent("e4", "Gate sealed", messages, ["a2"]);
            const e5 = settledEvent("e5", "Ferry left", messages, ["u3"]);
            const mist = loreEntry("Mist", { id: "mist" });
            const harbor = charPage("harbor", "Harbor", "Deep port", "always");

            const h = makeHarness({
                template,
                messages,
                lore: [mist, loreEntry("Cloud", { key: "rain" })],
                pages: [harbor],
                events: [e1, e2, e3, e4],
                policy: {
                    prefixFlushItems: 8,
                    flowHighWaterCount: 10,
                    flowLowWaterCount: 2,
                    rawBufferMaxTokens: 500,
                    rawBufferLowWaterTokens: 0,
                },
            });

            // Turn 1 commits charter + e1..e4 (4 > flowLowWaterCount = 2).
            const t1 = await h.send("fog");
            expect(t1.loreCache?.reason).toBe("initial");
            expect(t1.memoryPlacement?.action).toBe("initial");
            expect(t1.memorySnapshot?.prefixFlowCount).toBe(4);
            expect(t1.texts.join("\n")).toContain("third");

            // Turn 2: add e5 (covered message u3 enters rawBuffer, 1 pending item < prefixFlushItems = 8)
            // while changing only dynamic tail (rain) keeps both prefixes intact.
            h.setEvents([e1, e2, e3, e4, e5]);
            const t2 = await h.send("rain");
            expect(t2.loreCache).not.toHaveProperty("reason");
            expect(t2.memoryPlacement).toMatchObject({ action: "reused", staged: true });
            expect(t2.texts[1]).toBe("Mist");
            expect(t2.memorySnapshot?.prefixFlowCount).toBe(4);
            expect(t2.memorySnapshot?.rawBufferTokens).toBeGreaterThan(0);
            expect(t2.memorySnapshot?.rawBufferTrimmed).toBe(false);

            // Turn 3: edit Mist (lorebook body changes); e5 promotes into longTerm immediately without
            // shrinking e1..e4 down to flowLowWaterCount=2 and without batch-trimming rawBuffer.
            h.setLore([loreEntry("Dense Mist", { id: "mist-edited" }), loreEntry("Cloud", { key: "rain" })]);
            const t3 = await h.send("fog");
            expect(t3.loreCache?.reason).toBe("entryChanged");
            expect(t3.memoryPlacement).toMatchObject({ action: "rebuilt", reason: "longTerm_flush" });
            expect(
                t3.memorySnapshot?.prefixItems
                    .filter((item) => item.lane === "flow" && item.reason === "timeline")
                    .map((i) => i.id),
            ).toEqual(["e5", "e4", "e3", "e2", "e1"]);
            expect(t3.memorySnapshot?.rawBufferTrimmed).toBe(false);
            expect(t3.memorySnapshot?.rawBufferTokens).toBeGreaterThan(0);
            // Promoted e5 must appear once in longTerm, not duplicated in the dynamic volatile block.
            expect(t3.texts.join("\n").match(/Ferry left/g)?.length ?? 0).toBe(1);
        });

        it("promotes pending longTerm items when a non-system lorebook entry changes cardHash", async () => {
            const ada = charPage("ada", "Ada", "Lighthouse keeper", "always");
            const ben = charPage("ben", "Ben", "Harbor pilot", "auto");
            const h = makeHarness({
                template,
                lore: [loreEntry("Mist"), loreEntry("@@role user\nAsk", { key: "ask" })],
                pages: [ada],
            });
            await h.send("fog");

            h.setPages([ada, ben]);
            h.setStage(["ben"]);
            const t2 = await h.send("ask fog");
            expect(t2.loreCache).not.toHaveProperty("reason");
            expect(t2.memoryPlacement).toMatchObject({ action: "rebuilt", reason: "longTerm_flush" });
            expect(t2.memorySnapshot?.prefixItems.map((item) => item.id)).toContain("ben");
            expect(t2.texts.join("\n").match(/Harbor pilot/g)?.length ?? 0).toBe(1);
        });

        it("keeps longTerm reused on lorebook change when there are no pending items, and keeps lorebook when only longTerm changes", async () => {
            const ada = charPage("ada", "Ada", "Lighthouse keeper", "always");
            const h = makeHarness({
                template,
                lore: [
                    loreEntry("Tower", { alwaysActive: true, insertorder: 200 }),
                    loreEntry("Mist", { id: "mist" }),
                    loreEntry("Cloud", { key: "rain" }),
                ],
                pages: [ada],
            });
            const t1 = await h.send("fog");
            expect(t1.formated[1].content).toContain("Mist");

            // No pending memory items: lorebook change leaves memory reused.
            h.setLore([
                loreEntry("Tower", { alwaysActive: true, insertorder: 200 }),
                loreEntry("Clear Mist", { id: "mist-2" }),
                loreEntry("Cloud", { key: "rain" }),
            ]);
            const t2 = await h.send("fog");
            expect(t2.loreCache?.reason).toBe("entryChanged");
            expect(t2.memoryPlacement).toMatchObject({ action: "reused" });
            const t2LoreBytes = JSON.stringify(t2.formated[1]);
            expect(t2.formated[1].content).toBe("Tower");

            // Only longTerm changes: preceding lorebook stays byte-identical.
            h.setPages([charPage("ada", "Ada", "Harbor master", "always")]);
            const t3 = await h.send("rain");
            expect(t3.loreCache).not.toHaveProperty("reason");
            expect(JSON.stringify(t3.formated[1])).toBe(t2LoreBytes);
            expect(t3.memoryPlacement).toMatchObject({ action: "rebuilt", reason: "longTerm_changed" });
            expect(t3.texts.join("\n")).toContain("Harbor master");
        });

        it("does not force longTerm rebuild when lorebook rebuilds to identical card bytes within TTL", async () => {
            const ada = charPage("ada", "Ada", "Lighthouse keeper", "always");
            const ben = charPage("ben", "Ben", "Harbor pilot", "auto");
            const h = makeHarness({
                template,
                lore: [loreEntry("Mist")],
                pages: [ada],
            });
            await h.send("fog");

            h.setPages([ada, ben]);
            h.setStage(["ben"]);
            // Only lore's ttlMs is overridden to force a lore rebuild; transmitted card stays "Mist" and memory TTL is valid.
            const t2 = await h.send("fog", { loreTtlMs: 1 });
            expect(t2.loreCache?.reason).toBe("expired");
            expect(t2.texts[1]).toBe("Mist");
            expect(t2.memoryPlacement).toMatchObject({ action: "reused", staged: true });
            expect(t2.memorySnapshot?.prefixItems.map((item) => item.id)).not.toContain("ben");
        });

        it("handles simultaneous own rebuild reasons on lorebook and longTerm with existing memory policy", async () => {
            const messages: Entry[] = [
                { chatId: "u1", role: "user", data: "first" },
                { chatId: "a1", role: "char", data: "reply1" },
                { chatId: "u2", role: "user", data: "second" },
                { chatId: "a2", role: "char", data: "reply2" },
                { chatId: "u3", role: "user", data: "third" },
                { chatId: "a3", role: "char", data: "reply3" },
                { chatId: "u4", role: "user", data: "fog" },
            ];
            const e1 = settledEvent("e1", "Dock opened", messages, ["u1"]);
            const e2 = settledEvent("e2", "Lantern lit", messages, ["a1"]);
            const e3 = settledEvent("e3", "Bell rang", messages, ["u2"]);
            const e4 = settledEvent("e4", "Gate sealed", messages, ["a2"]);
            const h = makeHarness({
                template,
                messages,
                lore: [loreEntry("Mist", { id: "mist" })],
                pages: [charPage("harbor", "Harbor", "Deep port", "always")],
                events: [e1, e2, e3],
                policy: {
                    prefixFlushItems: 1,
                    flowHighWaterCount: 10,
                    flowLowWaterCount: 2,
                    rawBufferMaxTokens: 500,
                },
            });
            await h.send("fog");

            h.setEvents([e1, e2, e3, e4]);
            h.setLore([loreEntry("Heavy Mist", { id: "mist-2" })]);
            const t2 = await h.send("fog");
            expect(t2.loreCache?.reason).toBe("entryChanged");
            expect(t2.memoryPlacement).toMatchObject({ action: "rebuilt", reason: "longTerm_flush" });
            // Because memory triggered its own flush threshold, existing timeline compaction policy applies.
            expect(
                t2.memorySnapshot?.prefixItems
                    .filter((item) => item.lane === "flow" && item.reason === "timeline")
                    .map((i) => i.id),
            ).toEqual(["e4", "e3"]);
        });

        it("skips invalid and over-budget pending items when coalescing onto a lorebook break", async () => {
            const messages: Entry[] = [
                { chatId: "u1", role: "user", data: "first" },
                { chatId: "a1", role: "char", data: "reply1" },
                { chatId: "u2", role: "user", data: "fog" },
            ];
            const valid = charPage("ada", "Ada", "Keeper", "always");
            const fit = charPage("ben", "Ben", "Pilot", "auto");
            const oversized = charPage("cora", "Cora", "X".repeat(5000), "auto");
            const invalid = settledEvent("bad", "Changed source", messages, ["u1"]);
            const h = makeHarness({
                template,
                messages,
                lore: [loreEntry("Mist", { id: "mist" })],
                pages: [valid],
                policy: { prefixFlushItems: 8 },
            });
            await h.send("fog");

            // Mutate message u1 so `invalid` becomes stale, and add both a fitting page and an oversized page.
            messages[0].data = "tampered";
            h.setEvents([invalid]);
            h.setPages([valid, fit, oversized]);
            h.setStage(["ben", "cora"]);
            h.setLore([loreEntry("Dense Mist", { id: "mist-2" })]);
            h.setLaneTargets({ flow: 100, pages: 180, events: 0, evidence: 0, threads: 0 });
            const t2 = await h.send("fog");
            expect(t2.loreCache?.reason).toBe("entryChanged");
            expect(t2.memoryPlacement).toMatchObject({ action: "rebuilt", reason: "longTerm_flush" });
            const ids = t2.memorySnapshot?.prefixItems.map((item) => item.id) ?? [];
            expect(ids).toContain("ben");
            expect(ids).not.toContain("cora");
            expect(ids).not.toContain("bad");
        });

        it("rebuilds both on preceding prompt change without shrinking timeline or purging rawBuffer", async () => {
            const messages: Entry[] = [
                { chatId: "u1", role: "user", data: "first" },
                { chatId: "a1", role: "char", data: "reply1" },
                { chatId: "u2", role: "user", data: "second" },
                { chatId: "a2", role: "char", data: "reply2" },
                { chatId: "u3", role: "user", data: "third" },
                { chatId: "a3", role: "char", data: "reply3" },
                { chatId: "u4", role: "user", data: "fog" },
            ];
            const e1 = settledEvent("e1", "Dock opened", messages, ["u1"]);
            const e2 = settledEvent("e2", "Lantern lit", messages, ["a1"]);
            const e3 = settledEvent("e3", "Bell rang", messages, ["u2"]);
            const e4 = settledEvent("e4", "Gate sealed", messages, ["a2"]);
            const h = makeHarness({
                template,
                messages,
                lore: [loreEntry("Mist"), loreEntry("Cloud", { key: "rain" })],
                pages: [charPage("harbor", "Harbor", "Deep port", "always")],
                events: [e1, e2, e3],
                policy: {
                    prefixFlushItems: 8,
                    flowHighWaterCount: 10,
                    flowLowWaterCount: 2,
                    rawBufferMaxTokens: 500,
                },
            });
            await h.send("fog");
            h.setEvents([e1, e2, e3, e4]);
            const t2 = await h.send("rain");
            expect(t2.loreCache).not.toHaveProperty("reason");
            expect(t2.memoryPlacement).toMatchObject({ action: "reused", staged: true });

            h.chat.scriptstate!.$season = "Winter";
            const t3 = await h.send("rain");
            expect(t3.loreCache?.reason).toBe("prefixChanged");
            expect(t3.texts[0]).toBe("Winter");
            expect(t3.texts[1]).toBe("Cloud");
            expect(t3.memoryPlacement).toMatchObject({ action: "rebuilt", reason: "longTerm_flush" });
            expect(
                t3.memorySnapshot?.prefixItems
                    .filter((item) => item.lane === "flow" && item.reason === "timeline")
                    .map((i) => i.id),
            ).toEqual(["e4", "e3", "e2", "e1"]);
            expect(t3.memorySnapshot?.rawBufferTrimmed).toBe(false);
        });

        it("supports implicit longTerm prefix without an explicit memory card", async () => {
            const ada = charPage("ada", "Ada", "Lighthouse keeper", "always");
            const ben = charPage("ben", "Ben", "Harbor pilot", "auto");
            const h = makeHarness({
                template: [prefixNote, loreCard, beforeLast, dynamic, last],
                lore: [loreEntry("Mist"), loreEntry("Cloud", { key: "rain" })],
                pages: [ada],
            });
            const t1 = await h.send("fog");
            const loreBytes = JSON.stringify(t1.formated[1]);

            h.setPages([ada, ben]);
            h.setStage(["ben"]);
            const t2 = await h.send("rain");
            expect(t2.loreCache).not.toHaveProperty("reason");
            expect(JSON.stringify(t2.formated[1])).toBe(loreBytes);
            expect(t2.memoryPlacement).toMatchObject({ action: "reused", staged: true });

            // Preceding prompt change rebuilds both and keeps the <Previous Conversation> wrapper.
            h.chat.scriptstate!.$season = "Spring";
            const t3 = await h.send("rain");
            expect(t3.loreCache?.reason).toBe("prefixChanged");
            expect(t3.memoryPlacement).toMatchObject({ action: "rebuilt", reason: "longTerm_flush" });
            expect(t3.memorySnapshot?.prefixItems.map((item) => item.id)).toContain("ben");
            const wrapped = t3.formated.find((entry) => entry.content.includes("Harbor pilot"));
            expect(wrapped?.content.startsWith("<Previous Conversation>")).toBe(true);
            expect(wrapped?.content.endsWith("</Previous Conversation>")).toBe(true);
        });
    });

    describe("longTerm -> lorebook order", () => {
        const template = [prefixNote, memoryCard, betweenNote, loreCard, beforeLast, dynamic, last];

        it("rebuilds trailing lorebook when longTerm changes and preserves front longTerm when only lorebook changes", async () => {
            const ada = charPage("ada", "Ada", "Lighthouse keeper", "always");
            const ben = charPage("ben", "Ben", "Harbor pilot", "auto");
            const h = makeHarness({
                template,
                lore: [loreEntry("Mist"), loreEntry("Cloud", { key: "rain" })],
                pages: [ada],
            });
            const t1 = await h.send("fog");
            expect(t1.loreCache?.reason).toBe("initial");
            expect(t1.memoryPlacement?.action).toBe("initial");

            // Stage ben (below flush threshold) and move Cloud into the tail.
            h.setPages([ada, ben]);
            h.setStage(["ben"]);
            const t2 = await h.send("rain");
            expect(t2.loreCache).not.toHaveProperty("reason");
            expect(t2.memoryPlacement).toMatchObject({ action: "reused", staged: true });
            const memBytes = JSON.stringify(t2.formated[1]);

            // Only lorebook body changes: front longTerm stays byte-identical and ben stays staged.
            h.setLore([loreEntry("Clear Sky", { id: "sky" }), loreEntry("Cloud", { key: "rain" })]);
            const t3 = await h.send("rain");
            expect(t3.loreCache?.reason).toBe("entryChanged");
            expect(t3.memoryPlacement).toMatchObject({ action: "reused", staged: true });
            expect(JSON.stringify(t3.formated[1])).toBe(memBytes);
            expect(t3.memorySnapshot?.prefixItems.map((item) => item.id)).not.toContain("ben");

            // Prompt change between memory and lorebook also keeps front longTerm intact.
            h.chat.scriptstate!.$mood = "Tense";
            const t4 = await h.send("rain");
            expect(t4.loreCache?.reason).toBe("prefixChanged");
            expect(t4.memoryPlacement).toMatchObject({ action: "reused", staged: true });
            expect(JSON.stringify(t4.formated[1])).toBe(memBytes);

            // longTerm body changes: trailing lorebook rebuilds on the same turn.
            h.setPages([charPage("ada", "Ada", "Port captain", "always"), ben]);
            const t5 = await h.send("fog");
            expect(t5.memoryPlacement).toMatchObject({ action: "rebuilt", reason: "longTerm_changed" });
            expect(t5.loreCache?.reason).toBe("prefixChanged");
            expect(t5.texts.join("\n")).toContain("Port captain");
            expect(t5.texts.join("\n")).not.toContain("Lighthouse keeper");
        });

        it("does not force trailing lorebook rebuild when longTerm rebuilds to identical transmitted bytes within TTL", async () => {
            const ada = charPage("ada", "Ada", "Lighthouse keeper", "always");
            const h = makeHarness({
                template,
                lore: [loreEntry("Mist"), loreEntry("Cloud", { key: "rain" })],
                pages: [ada],
            });
            const t1 = await h.send("fog");
            const loreBytes = JSON.stringify(t1.formated[3]);

            const t2 = await h.send("rain", { memoryForceRebuild: true });
            expect(t2.memoryPlacement).toMatchObject({ action: "rebuilt", reason: "forced" });
            expect(t2.loreCache).not.toHaveProperty("reason");
            expect(JSON.stringify(t2.formated[3])).toBe(loreBytes);
        });

        it("rebuilds both on preceding prompt change before memory without shrinking timeline or purging rawBuffer", async () => {
            const messages: Entry[] = [
                { chatId: "u1", role: "user", data: "first" },
                { chatId: "a1", role: "char", data: "reply1" },
                { chatId: "u2", role: "user", data: "second" },
                { chatId: "a2", role: "char", data: "reply2" },
                { chatId: "u3", role: "user", data: "third" },
                { chatId: "a3", role: "char", data: "reply3" },
                { chatId: "u4", role: "user", data: "fog" },
            ];
            const e1 = settledEvent("e1", "Dock opened", messages, ["u1"]);
            const e2 = settledEvent("e2", "Lantern lit", messages, ["a1"]);
            const e3 = settledEvent("e3", "Bell rang", messages, ["u2"]);
            const e4 = settledEvent("e4", "Gate sealed", messages, ["a2"]);
            const h = makeHarness({
                template,
                messages,
                lore: [loreEntry("Mist"), loreEntry("Cloud", { key: "rain" })],
                pages: [charPage("harbor", "Harbor", "Deep port", "always")],
                events: [e1, e2, e3],
                policy: {
                    prefixFlushItems: 8,
                    flowHighWaterCount: 10,
                    flowLowWaterCount: 2,
                    rawBufferMaxTokens: 500,
                },
            });
            await h.send("fog");
            h.setEvents([e1, e2, e3, e4]);
            const t2 = await h.send("rain");
            expect(t2.loreCache).not.toHaveProperty("reason");
            expect(t2.memoryPlacement).toMatchObject({ action: "reused", staged: true });

            h.chat.scriptstate!.$season = "Winter";
            const t3 = await h.send("rain");
            expect(t3.memoryPlacement).toMatchObject({ action: "rebuilt", reason: "longTerm_flush" });
            expect(t3.loreCache?.reason).toBe("prefixChanged");
            expect(t3.texts[0]).toBe("Winter");
            expect(t3.texts[3]).toBe("Cloud");
            expect(
                t3.memorySnapshot?.prefixItems
                    .filter((item) => item.lane === "flow" && item.reason === "timeline")
                    .map((i) => i.id),
            ).toEqual(["e4", "e3", "e2", "e1"]);
            expect(t3.memorySnapshot?.rawBufferTrimmed).toBe(false);
            expect(t3.texts.join("\n").match(/Gate sealed/g)?.length ?? 0).toBe(1);
        });

        it("keeps both prefixes on dynamic-only changes and rebuilds both on TTL expiry", async () => {
            const messages: Entry[] = [
                { chatId: "u1", role: "user", data: "first" },
                { chatId: "a1", role: "char", data: "reply1" },
                { chatId: "u2", role: "user", data: "second" },
                { chatId: "a2", role: "char", data: "reply2" },
                { chatId: "u3", role: "user", data: "third" },
                { chatId: "a3", role: "char", data: "reply3" },
                { chatId: "u4", role: "user", data: "fog" },
            ];
            const e1 = settledEvent("e1", "Dock opened", messages, ["u1"]);
            const e2 = settledEvent("e2", "Lantern lit", messages, ["a1"]);
            const e3 = settledEvent("e3", "Bell rang", messages, ["u2"]);
            const h = makeHarness({
                template,
                messages,
                lore: [loreEntry("Mist"), loreEntry("Cloud", { key: "rain" })],
                pages: [charPage("harbor", "Harbor", "Deep port", "always")],
                events: [e1, e2, e3],
                threads: [{ id: "t1", title: "Inspect the pier", who: [], state: "open" }],
                policy: {
                    prefixFlushItems: 8,
                    flowHighWaterCount: 10,
                    flowLowWaterCount: 2,
                    rawBufferMaxTokens: 500,
                },
            });
            const t1 = await h.send("fog");
            const stablePrefix = JSON.stringify(prefixBeforeDynamic(t1.formated, "Inspect the pier"));

            h.setThreads([{ id: "t1", title: "Check the lighthouse", who: [], state: "open" }]);
            const t2 = await h.send("rain");
            expect(t2.loreCache).not.toHaveProperty("reason");
            expect(t2.memoryPlacement).toMatchObject({ action: "reused" });
            expect(JSON.stringify(prefixBeforeDynamic(t2.formated, "<Active Lorebook Entries>"))).toBe(stablePrefix);

            // TTL expiry compacts timeline down to flowLowWaterCount=2 and rebuilds lorebook together.
            const t3 = await h.send("rain", { elapsed: 300_001 });
            expect(t3.loreCache?.reason).toBe("expired");
            expect(t3.memoryPlacement).toMatchObject({ action: "rebuilt", reason: "ttl_expired" });
            expect(
                t3.memorySnapshot?.prefixItems
                    .filter((item) => item.lane === "flow" && item.reason === "timeline")
                    .map((i) => i.id),
            ).toEqual(["e3", "e2"]);
            expect(t3.memorySnapshot?.coalescedMaintenance?.reason).toBe("estimated_ttl_expired");
        });
    });
});
