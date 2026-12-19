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
    aiModel?: string;
    loreCacheMode?: "off" | "split" | "snapshot";
    laneSplit?: "auto" | "manual";
    firstMessageDisabled?: boolean;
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
        promptSettings: { loreCacheMode: arg.loreCacheMode ?? "snapshot" },
        maxContext: arg.maxContext ?? 8000,
        hypaV3: true,
        db: {
            memoryAlgorithmType: "structuredMemory",
            ...(arg.aiModel ? { aiModel: arg.aiModel } : {}),
        },
        embeddings: { db: {}, redact: (text: string) => text } as unknown as MemoryHost["embeddings"],
    });
    if (arg.firstMessageDisabled) {
        chat.firstMessageDisabled = true;
    }
    const preset = host.db.hypaV3Presets[0];
    preset.settings.memoryTokensRatio = 0.4;
    preset.settings.structured = {
        ...(preset.settings.structured ?? {}),
        windowTurns: arg.windowTurns ?? 1,
        flowKeyLineEvents: 0,
        laneSplit: arg.laneSplit ?? "manual",
        ...(arg.laneSplit === "auto"
            ? {}
            : {
                  laneTargets: {
                      flow: 1200,
                      pages: 1200,
                      events: 0,
                      evidence: 0,
                      threads: 400,
                  },
              }),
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

    async function sendRaw(
        lastText: string,
        opts: {
            elapsed?: number;
            loreTtlMs?: number;
            memoryForceRebuild?: boolean;
            memoryTtlMs?: number;
            skipCommit?: boolean;
            toolSchemaTokens?: number;
            insertedMessages?: OpenAIChat[];
        } = {},
    ) {
        chat.message.at(-1)!.data = lastText;
        now += opts.elapsed ?? 1000;
        host.toolSchemaTokens = opts.toolSchemaTokens !== undefined ? async () => opts.toolSchemaTokens! : undefined;
        host.insertedMessages = opts.insertedMessages;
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
        return await assemblePrompt(host, {
            chatAdditonalTokens: 3,
            continue: false,
            generationId: "coord",
            stageTimings: { stage1Duration: 0, stage2Duration: 0 },
            stopOverLoreBudget: true,
        });
    }

    async function send(
        lastText: string,
        opts: {
            elapsed?: number;
            loreTtlMs?: number;
            memoryForceRebuild?: boolean;
            memoryTtlMs?: number;
            skipCommit?: boolean;
            toolSchemaTokens?: number;
            insertedMessages?: OpenAIChat[];
        } = {},
    ) {
        const result = await sendRaw(lastText, opts);
        if (result.type !== "prompt") throw new Error(JSON.stringify(result));
        if (!opts.skipCommit) {
            if (result.lorePlacement) previousLore = { ...result.lorePlacement, committedAt: now };
            if (result.memoryPlacement) previousMemory = { ...result.memoryPlacement, committedAt: now };
        }
        const report = result.generationInfo.context!;
        expect(report.input).toBe(await countPromptTokens(host.tokenizer, result.formated));
        return {
            report,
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
        sendRaw,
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

describe("coordination regression checks", () => {
    const memoryFirst = [prefixNote, memoryCard, loreCard, beforeLast, dynamic, last];
    const ada = charPage("ada", "Ada", "Lighthouse keeper", "always");
    const ben = charPage("ben", "Ben", "Harbor pilot", "auto");

    it("sends newly fitting history on the same turn as late reselection", async () => {
        const oldText = "OLD" + "x".repeat(780);
        const h = makeHarness({
            template: memoryFirst,
            lore: [loreEntry("Mist")],
            pages: [ada, charPage("x", "Jack", "J".repeat(225), "auto")],
            stage: ["x"],
            maxContext: 1300,
            messages: [
                { chatId: "u1", role: "user", data: oldText },
                { chatId: "a1", role: "char", data: "ok" },
                { chatId: "u2", role: "user", data: "two" },
                { chatId: "a2", role: "char", data: "reply" },
                { chatId: "u3", role: "user", data: "fog" },
            ],
        });
        await h.send("fog");
        h.setStage([]);
        const pinned = await h.send("fog");
        expect(pinned.memorySnapshot?.prefixItems.map((item) => item.id)).toContain("x");
        h.chat.scriptstate!.$season = "Cold";
        const changed = await h.send("fog");
        const repeated = await h.send("fog");
        expect(changed.memorySnapshot?.prefixItems.map((item) => item.id)).not.toContain("x");
        expect(repeated.texts).toContain(oldText);
        expect(changed.report.memory?.gapTokens).toBe(0);
        expect(changed.texts.includes(oldText)).toBe(true);
    });

    it("preserves affordable timeline details when lore alone changes", async () => {
        const messages: Entry[] = Array.from({ length: 17 }, (_, i) => ({
            chatId: "m" + i,
            role: i % 2 ? "char" : "user",
            data: "chat" + i,
        }));
        const events = Array.from({ length: 4 }, (_, i) =>
            settledEvent("e" + i, "Details  " + i + " summary", messages, ["m" + i]),
        );
        const pre = charPage("pre", "Pre", "p".repeat(430), "auto");
        const ext = charPage("ext", "Ext", "X".repeat(148), "auto");
        const run = async (policy?: Partial<PlacementPolicy>) => {
            const h = makeHarness({
                template: [prefixNote, loreCard, memoryCard, beforeLast, dynamic, last],
                lore: [loreEntry("Mist")],
                pages: [ada, pre],
                stage: ["pre"],
                events,
                messages,
                maxContext: 2700,
                policy,
            });
            await h.send("fog");
            h.setPages([ada, pre, ext]);
            h.setStage(["pre", "ext"]);
            const before = await h.send("fog");
            expect(before.memoryPlacement?.staged).toBe(true);
            expect(before.memorySnapshot?.prefixFlowCount).toBe(4);
            h.setLore([loreEntry("Fog changed")]);
            const after = await h.send("fog");
            expect(after.memorySnapshot?.prefixItems.map((item) => item.id)).toContain("ext");
            return after;
        };
        const control = await run({ lowWaterRatio: 1 });
        expect(control.memorySnapshot?.prefixFlowCount).toBe(4);
        expect(control.report.memory!.tokens).toBeLessThanOrEqual(control.report.memory!.budget!);
        const actual = await run();
        expect(actual.memorySnapshot?.prefixFlowCount).toBe(4);
    });

    it("keeps both prefixes when a variable only adds discarded trailing whitespace", async () => {
        const h = makeHarness({
            template: memoryFirst,
            lore: [loreEntry("Mist"), loreEntry("Cloud", { key: "rain" })],
            pages: [ada],
        });
        await h.send("fog");
        h.setPages([ada, ben]);
        h.setStage(["ben"]);
        const before = await h.send("rain");
        expect(before.memoryPlacement?.staged).toBe(true);
        h.chat.scriptstate!.$season = "Fall ";
        const after = await h.send("rain");
        expect(after.texts[0]).toBe(before.texts[0]);
        expect(after.memoryPlacement?.action).toBe("reused");
        expect(after.loreCache).not.toHaveProperty("reason");
        expect(after.texts).toEqual(before.texts);
    });

    it("uses the cache break between lore and memory to promote pending memory", async () => {
        const h = makeHarness({
            template: [prefixNote, loreCard, betweenNote, memoryCard, beforeLast, dynamic, last],
            lore: [loreEntry("Mist")],
            pages: [ada],
        });
        await h.send("fog");
        h.setPages([ada, ben]);
        h.setStage(["ben"]);
        const before = await h.send("fog");
        expect(before.memoryPlacement?.staged).toBe(true);
        h.chat.scriptstate!.$mood = "Tense";
        const after = await h.send("fog");
        expect(after.texts.slice(0, 3)).toEqual(["Fall", "Mist", "Tense"]);
        expect(after.loreCache).not.toHaveProperty("reason");
        expect(after.memorySnapshot?.prefixItems.map((item) => item.id)).toContain("ben");
    });

    it("restores newly fitting history with implicit longTerm placement on the same turn", async () => {
        const oldText = "OLD" + "x".repeat(820);
        const h = makeHarness({
            template: [prefixNote, loreCard, beforeLast, dynamic, last],
            lore: [loreEntry("Mist")],
            pages: [ada, charPage("x", "Jack", "J".repeat(225), "auto")],
            stage: ["x"],
            maxContext: 1300,
            firstMessageDisabled: true,
            messages: [
                { chatId: "u1", role: "user", data: oldText },
                { chatId: "a1", role: "char", data: "ok" },
                { chatId: "u2", role: "user", data: "two" },
                { chatId: "a2", role: "char", data: "reply" },
                { chatId: "u3", role: "user", data: "fog" },
            ],
        });
        await h.send("fog");
        h.setStage([]);
        const pinned = await h.send("fog");
        expect(pinned.memorySnapshot?.prefixItems.map((item) => item.id)).toContain("x");
        expect(pinned.texts).not.toContain(oldText);
        expect(pinned.report.memory?.coverage).toBe("gap");
        expect(pinned.report.memory?.gapTokens).toBeGreaterThan(0);

        h.chat.scriptstate!.$season = "Cold";
        const changed = await h.send("fog");
        expect(changed.loreCache?.reason).toBe("prefixChanged");
        expect(changed.memoryPlacement).toMatchObject({ action: "rebuilt", reason: "forced" });
        expect(changed.memorySnapshot?.prefixItems.map((item) => item.id)).not.toContain("x");
        expect(changed.report.memory?.coverage).toBe("covered");
        expect(changed.report.memory?.gapTokens).toBe(0);
        expect(changed.texts.filter((text) => text === oldText)).toHaveLength(1);

        const wrapped = changed.formated.find((entry) => entry.content.includes("Lighthouse keeper"));
        expect(wrapped?.content.startsWith("<Previous Conversation>")).toBe(true);
        expect(wrapped?.content.endsWith("</Previous Conversation>")).toBe(true);
        expect(wrapped?.content.match(/<Previous Conversation>/g)?.length).toBe(1);

        const wrappedIndex = changed.formated.indexOf(wrapped!);
        expect(changed.texts.slice(wrappedIndex + 1)).toEqual([
            oldText,
            "ok",
            "two",
            "reply",
            "Current point: Turn 3.",
            "fog",
        ]);
    });

    it("re-splices depth-positioned lore entries and updates removable flags after late reselection", async () => {
        const oldText = "OLD" + "x".repeat(820);
        const h = makeHarness({
            template: memoryFirst,
            lore: [
                loreEntry("Mist"),
                loreEntry("@@depth 1\nDepth {{getvar::season}}", { alwaysActive: true }),
                loreEntry("@@reverse_depth 1\nReverse {{getvar::season}}", { alwaysActive: true }),
            ],
            pages: [ada, charPage("x", "Jack", "J".repeat(225), "auto")],
            stage: ["x"],
            maxContext: 1320,
            firstMessageDisabled: true,
            messages: [
                { chatId: "u1", role: "user", data: oldText },
                { chatId: "a1", role: "char", data: "ok" },
                { chatId: "u2", role: "user", data: "two" },
                { chatId: "a2", role: "char", data: "reply" },
                { chatId: "u3", role: "user", data: "fog" },
            ],
        });
        await h.send("fog");
        h.setStage([]);
        const pinned = await h.send("fog");
        expect(pinned.texts).not.toContain(oldText);
        expect(pinned.texts.slice(3)).toEqual([
            "ok",
            "Depth Fall",
            "two",
            "reply",
            "Reverse Fall",
            "Current point: Turn 3.",
            "fog",
        ]);

        // With extra tool schemas forcing token rechecking, the newly re-included entry must be removable.
        h.chat.scriptstate!.$season = "Cold";
        const rechecked = await h.send("fog", { skipCommit: true, toolSchemaTokens: 260 });
        expect(rechecked.memoryPlacement).toMatchObject({ action: "rebuilt", reason: "forced" });
        expect(rechecked.loreCache?.reason).toBe("prefixChanged");
        expect(rechecked.texts.slice(3)).toEqual([
            "Depth Cold",
            "ok",
            "two",
            "reply",
            "Reverse Cold",
            "Current point: Turn 3.",
            "fog",
        ]);
        expect(rechecked.report.memory?.coverage).toBe("gap");
        expect(rechecked.report.memory?.gapTokens).toBeGreaterThan(0);

        // When it fits, the re-included entry stays intact with removable=true and depth lore shifts to match.
        const changed = await h.send("fog");
        expect(changed.memoryPlacement).toMatchObject({ action: "rebuilt", reason: "forced" });
        expect(changed.loreCache?.reason).toBe("prefixChanged");
        expect(changed.report.memory?.coverage).toBe("covered");
        expect(changed.report.memory?.gapTokens).toBe(0);
        expect(changed.texts.slice(3)).toEqual([
            oldText,
            "Depth Cold",
            "ok",
            "two",
            "reply",
            "Reverse Cold",
            "Current point: Turn 3.",
            "fog",
        ]);
        expect(changed.formated.find((entry) => entry.content === oldText)?.removable).toBe(true);
        expect(changed.formated.find((entry) => entry.content === "reply")?.removable).toBeUndefined();
        expect(changed.formated.find((entry) => entry.content === "fog")?.removable).toBeUndefined();
    });

    it("drops newly overflowing history on the same turn when late reselection grows the memory card", async () => {
        const oldText = "OLD" + "x".repeat(710);
        const small = charPage("small", "Sam", "S".repeat(100), "auto");
        const big = charPage("big", "Bea", "B".repeat(200), "auto");
        const h = makeHarness({
            template: memoryFirst,
            lore: [loreEntry("Mist")],
            pages: [ada, small],
            stage: ["small"],
            maxContext: 1200,
            firstMessageDisabled: true,
            messages: [
                { chatId: "u1", role: "user", data: oldText },
                { chatId: "a1", role: "char", data: "ok" },
                { chatId: "u2", role: "user", data: "two" },
                { chatId: "a2", role: "char", data: "reply" },
                { chatId: "u3", role: "user", data: "fog" },
            ],
        });
        h.setLaneTargets({ flow: 0, pages: 180, events: 0, evidence: 0, threads: 0 });
        const t1 = await h.send("fog");
        expect(t1.texts).toContain(oldText);
        expect(t1.report.memory?.coverage).toBe("covered");
        expect(t1.report.memory?.gapTokens).toBe(0);

        // Retain small off-stage so big does not fit into fast-reuse remaining budget while staying below flush threshold.
        h.setPages([ada, small, big]);
        h.setStage(["big"]);
        const before = await h.send("fog");
        expect(before.memoryPlacement?.action).toBe("reused");
        expect(before.memorySnapshot?.prefixItems.map((item) => item.id)).toContain("small");
        expect(before.memorySnapshot?.prefixItems.map((item) => item.id)).not.toContain("big");
        expect(before.texts).toContain(oldText);
        expect(before.report.memory?.coverage).toBe("covered");
        expect(before.report.memory?.gapTokens).toBe(0);

        // Preceding prefix change triggers late reselection: small is evicted, big is promoted, and oldText overflows.
        h.chat.scriptstate!.$season = "Cold";
        const changed = await h.send("fog");
        expect(changed.memoryPlacement).toMatchObject({ action: "rebuilt", reason: "longTerm_flush" });
        expect(changed.loreCache?.reason).toBe("prefixChanged");
        expect(changed.memorySnapshot?.prefixItems.map((item) => item.id)).toContain("big");
        expect(changed.memorySnapshot?.prefixItems.map((item) => item.id)).not.toContain("small");
        expect(changed.texts.join("\n")).toContain("B".repeat(200));
        expect(changed.texts).not.toContain(oldText);
        expect(changed.texts.slice(3)).toEqual(["ok", "two", "reply", "Current point: Turn 3.", "fog"]);
        expect(changed.report.memory?.coverage).toBe("gap");
        expect(changed.report.memory?.gapTokens).toBeGreaterThan(0);

        const repeated = await h.send("fog");
        expect(repeated.texts).not.toContain(oldText);
        expect(repeated.report.memory?.gapTokens).toBe(changed.report.memory?.gapTokens);
    });

    it("preserves affordable timeline details under auto lane split on lorebook change while keeping memory-owned compaction", async () => {
        const messages: Entry[] = Array.from({ length: 17 }, (_, i) => ({
            chatId: "m" + i,
            role: i % 2 ? "char" : "user",
            data: "chat" + i,
        }));
        const events = Array.from({ length: 4 }, (_, i) =>
            settledEvent("e" + i, `Event ${i} ${"d".repeat(52)}`, messages, ["m" + i]),
        );
        const pre = charPage("pre", "Pre", "p".repeat(195), "auto");
        const ext = charPage("ext", "Ext", "X".repeat(155), "auto");

        const setup = async (policy?: Partial<PlacementPolicy>) => {
            const h = makeHarness({
                template: [prefixNote, loreCard, memoryCard, beforeLast, dynamic, last],
                lore: [loreEntry("Mist")],
                pages: [ada, pre],
                stage: ["pre"],
                events,
                messages,
                maxContext: 2700,
                laneSplit: "auto",
                policy,
            });
            const init = await h.send("fog");
            expect(init.memorySnapshot?.prefixFlowCount).toBe(4);
            h.setPages([ada, pre, ext]);
            h.setStage(["pre", "ext"]);
            return h;
        };

        // Lorebook-only change coalesces between 82% and 100% budget without capping timeline extension.
        const coalescedHarness = await setup();
        const staged = await coalescedHarness.send("fog");
        expect(staged.memoryPlacement).toMatchObject({ action: "reused", staged: true });
        expect(staged.memorySnapshot?.prefixFlowCount).toBe(4);

        coalescedHarness.setLore([loreEntry("Fog changed")]);
        const coalesced = await coalescedHarness.send("fog");
        const budget = coalesced.report.memory!.budget!;
        expect(coalesced.loreCache?.reason).toBe("entryChanged");
        expect(coalesced.memoryPlacement).toMatchObject({ action: "rebuilt", reason: "longTerm_flush" });
        expect(coalesced.memorySnapshot?.prefixItems.map((item) => item.id)).toContain("ext");
        expect(coalesced.memorySnapshot?.prefixFlowCount).toBe(4);
        expect(coalesced.report.memory!.tokens).toBeGreaterThan(Math.floor(budget * 0.82));
        expect(coalesced.report.memory!.tokens).toBeLessThanOrEqual(budget);
        const flowLane = coalesced.report.memory?.lanes?.find((lane) => lane.lane === "flow");
        expect(flowLane).toBeDefined();
        expect(flowLane!.spent).toBeGreaterThan(flowLane!.target);
        for (let i = 0; i < 4; i++) {
            expect(coalesced.texts.join("\n")).toContain(`Event ${i}`);
        }

        // Memory's own flush threshold still compacts via extensionMaximum/lowWaterRatio.
        const flushHarness = await setup({ prefixFlushItems: 1, flowLowWaterCount: 4 });
        const flushed = await flushHarness.send("fog");
        expect(flushed.memoryPlacement).toMatchObject({ action: "rebuilt", reason: "longTerm_flush" });
        expect(flushed.memorySnapshot?.prefixItems.map((item) => item.id)).toContain("ext");
        expect(flushed.memorySnapshot?.prefixFlowCount).toBeLessThan(4);

        // TTL expiry still compacts timeline details as a memory-owned rebuild.
        const ttlHarness = await setup({ flowLowWaterCount: 4 });
        const ttlStaged = await ttlHarness.send("fog");
        expect(ttlStaged.memoryPlacement).toMatchObject({ action: "reused", staged: true });
        const expired = await ttlHarness.send("fog", { elapsed: 300_001 });
        expect(expired.loreCache?.reason).toBe("expired");
        expect(expired.memoryPlacement).toMatchObject({ action: "rebuilt", reason: "ttl_expired" });
        expect(expired.memorySnapshot?.prefixItems.map((item) => item.id)).toContain("ext");
        expect(expired.memorySnapshot?.prefixFlowCount).toBeLessThan(4);
    });

    it("keeps lorebook and longTerm reused in loreFirst order when a user prefix only changes outer whitespace", async () => {
        const h = makeHarness({
            template: [prefixNote, loreCard, memoryCard, beforeLast, dynamic, last],
            lore: [loreEntry("Mist"), loreEntry("Cloud", { key: "rain" })],
            pages: [ada],
        });
        await h.send("fog");
        h.setPages([ada, ben]);
        h.setStage(["ben"]);
        const before = await h.send("rain");
        expect(before.loreCache).not.toHaveProperty("reason");
        expect(before.memoryPlacement).toMatchObject({ action: "reused", staged: true });

        for (const variant of ["Fall ", " Fall"]) {
            h.chat.scriptstate!.$season = variant;
            const after = await h.send("rain");
            expect(after.texts).toEqual(before.texts);
            expect(after.loreCache).not.toHaveProperty("reason");
            expect(after.memoryPlacement).toMatchObject({ action: "reused", staged: true });
            expect(after.memorySnapshot?.prefixItems.map((item) => item.id)).not.toContain("ben");
            expect(after.report.memory?.coverage).toBe("covered");
            expect(after.report.memory?.gapTokens).toBe(0);
        }
    });

    it("distinguishes discarded leading whitespace from internal merged trailing whitespace before lorebook on a merging model", async () => {
        const sysPrefixNote: PromptItem = {
            type: "plain",
            role: "system",
            type2: "normal",
            text: "{{getvar::season}}",
        };
        const cora = charPage("cora", "Cora", "Dock pilot", "auto");
        const h = makeHarness({
            template: [sysPrefixNote, loreCard, memoryCard, beforeLast, dynamic, last],
            aiModel: "claude-3-5-sonnet",
            lore: [loreEntry("Mist")],
            pages: [ada],
        });
        const t1 = await h.send("fog");
        expect(t1.texts[0]).toBe("Fall\n\nMist");

        h.setPages([ada, ben]);
        h.setStage(["ben"]);
        const staged = await h.send("fog");
        expect(staged.texts[0]).toBe("Fall\n\nMist");
        expect(staged.loreCache).not.toHaveProperty("reason");
        expect(staged.memoryPlacement).toMatchObject({ action: "reused", staged: true });

        // Leading whitespace is trimmed off the merged system entry, so transmitted text stays "Fall\n\nMist".
        h.chat.scriptstate!.$season = " Fall";
        const leading = await h.send("fog");
        expect(leading.texts[0]).toBe("Fall\n\nMist");
        expect(leading.texts).toEqual(staged.texts);
        expect(leading.loreCache).not.toHaveProperty("reason");
        expect(leading.memoryPlacement).toMatchObject({ action: "reused", staged: true });
        expect(leading.memorySnapshot?.prefixItems.map((item) => item.id)).not.toContain("ben");

        // Trailing whitespace becomes internal whitespace "Fall \n\nMist" after system merge, so both rebuild.
        h.chat.scriptstate!.$season = "Fall ";
        const trailing = await h.send("fog");
        expect(trailing.texts[0]).toBe("Fall \n\nMist");
        expect(trailing.loreCache?.reason).toBe("prefixChanged");
        expect(trailing.memoryPlacement).toMatchObject({ action: "rebuilt", reason: "longTerm_flush" });
        expect(trailing.memorySnapshot?.prefixItems.map((item) => item.id)).toContain("ben");
        expect(trailing.texts.join("\n")).toContain("Harbor pilot");
        expect(trailing.report.memory?.coverage).toBe("covered");
        expect(trailing.report.memory?.gapTokens).toBe(0);

        // Real body change is also detected and promotes newly staged memory.
        h.setPages([ada, ben, cora]);
        h.setStage(["ben", "cora"]);
        const stagedNext = await h.send("fog");
        expect(stagedNext.memoryPlacement).toMatchObject({ action: "reused", staged: true });

        h.chat.scriptstate!.$season = "Fall  day";
        const bodyChanged = await h.send("fog");
        expect(bodyChanged.texts[0]).toBe("Fall  day\n\nMist");
        expect(bodyChanged.loreCache?.reason).toBe("prefixChanged");
        expect(bodyChanged.memoryPlacement).toMatchObject({ action: "rebuilt", reason: "longTerm_flush" });
        expect(bodyChanged.memorySnapshot?.prefixItems.map((item) => item.id)).toContain("cora");
        expect(bodyChanged.texts.join("\n")).toContain("Dock pilot");
        expect(bodyChanged.report.memory?.coverage).toBe("covered");
        expect(bodyChanged.report.memory?.gapTokens).toBe(0);
    });

    it("distinguishes internal merged whitespace from discarded trailing whitespace across two system cards before memory on a merging model", async () => {
        const sysPrefixA: PromptItem = {
            type: "plain",
            role: "system",
            type2: "normal",
            text: "{{getvar::season}}",
        };
        const sysPrefixB: PromptItem = {
            type: "plain",
            role: "system",
            type2: "normal",
            text: "{{getvar::mood}}",
        };
        const h = makeHarness({
            template: [sysPrefixA, sysPrefixB, memoryCard, loreCard, beforeLast, dynamic, last],
            aiModel: "gpt-4o",
            lore: [loreEntry("Mist"), loreEntry("Cloud", { key: "rain" })],
            pages: [ada],
        });
        h.chat.scriptstate!.$mood = "Season";
        const t1 = await h.send("fog");
        expect(t1.texts[0]).toBe("Fall\n\nSeason");

        h.setPages([ada, ben]);
        h.setStage(["ben"]);
        const staged = await h.send("rain");
        expect(staged.texts[0]).toBe("Fall\n\nSeason");
        expect(staged.memoryPlacement).toMatchObject({ action: "reused", staged: true });
        expect(staged.loreCache).not.toHaveProperty("reason");

        // Second card does not merge into the separate memory section, so its trailing space is discarded.
        h.chat.scriptstate!.$mood = "Season ";
        const outerTrailing = await h.send("rain");
        expect(outerTrailing.texts[0]).toBe("Fall\n\nSeason");
        expect(outerTrailing.texts).toEqual(staged.texts);
        expect(outerTrailing.memoryPlacement).toMatchObject({ action: "reused", staged: true });
        expect(outerTrailing.loreCache).not.toHaveProperty("reason");
        expect(outerTrailing.memorySnapshot?.prefixItems.map((item) => item.id)).not.toContain("ben");

        // First card merges into the second card, so its trailing space becomes internal "Fall \n\nSeason".
        h.chat.scriptstate!.$mood = "Season";
        h.chat.scriptstate!.$season = "Fall ";
        const internalTrailing = await h.send("rain");
        expect(internalTrailing.texts[0]).toBe("Fall \n\nSeason");
        expect(internalTrailing.memoryPlacement).toMatchObject({ action: "rebuilt", reason: "longTerm_flush" });
        expect(internalTrailing.loreCache?.reason).toBe("prefixChanged");
        expect(internalTrailing.memorySnapshot?.prefixItems.map((item) => item.id)).toContain("ben");
        expect(internalTrailing.texts.join("\n")).toContain("Harbor pilot");
        expect(internalTrailing.texts.join("\n")).toContain("Cloud");
        expect(internalTrailing.report.memory?.coverage).toBe("covered");
        expect(internalTrailing.report.memory?.gapTokens).toBe(0);
    });

    it("keeps memory reused on intervening prompt change when no pending item can be promoted", async () => {
        const template = [prefixNote, loreCard, betweenNote, memoryCard, beforeLast, dynamic, last];
        const h = makeHarness({
            template,
            lore: [loreEntry("Mist")],
            pages: [ada],
        });
        await h.send("fog");

        // No pending items: intervening prompt change keeps both lorebook and memory reused.
        h.chat.scriptstate!.$mood = "Tense";
        const noPending = await h.send("fog");
        expect(noPending.texts.slice(0, 3)).toEqual(["Fall", "Mist", "Tense"]);
        expect(noPending.loreCache).not.toHaveProperty("reason");
        expect(noPending.memoryPlacement).toMatchObject({ action: "reused" });
        expect(noPending.memorySnapshot?.compactionCount).toBe(0);
        expect(noPending.report.memory?.coverage).toBe("covered");
        expect(noPending.report.memory?.gapTokens).toBe(0);

        // Only an oversized (> budget) pending page: still stays reused without forcing a rebuild.
        const oversized = charPage("cora", "Cora", "X".repeat(5000), "auto");
        h.setPages([ada, oversized]);
        h.setStage(["cora"]);
        h.chat.scriptstate!.$mood = "Stormy";
        const overMax = await h.send("fog");
        expect(overMax.texts.slice(0, 3)).toEqual(["Fall", "Mist", "Stormy"]);
        expect(overMax.loreCache).not.toHaveProperty("reason");
        expect(overMax.memoryPlacement).toMatchObject({ action: "reused" });
        expect(overMax.memorySnapshot?.compactionCount).toBe(0);
        expect(overMax.memorySnapshot?.prefixItems.map((item) => item.id)).not.toContain("cora");
        expect(overMax.report.memory?.coverage).toBe("covered");
        expect(overMax.report.memory?.gapTokens).toBe(0);

        // Pending page smaller than maxOptionalTokens yet squeezed out by remaining card budget also stays reused.
        const pre = charPage("pre", "Pre", "P".repeat(380), "auto");
        const squeezed = charPage("sq", "Squeezed", "Q".repeat(185), "auto");
        const tight = makeHarness({
            template,
            lore: [loreEntry("Mist")],
            pages: [ada, pre],
            stage: ["pre"],
            maxContext: 1800,
        });
        tight.setLaneTargets({ flow: 0, pages: 120, events: 0, evidence: 0, threads: 0 });
        const tightInit = await tight.send("fog");
        expect(tightInit.memorySnapshot?.prefixItems.map((item) => item.id)).toContain("pre");
        tight.setPages([ada, pre, squeezed]);
        tight.setStage(["pre", "sq"]);
        tight.chat.scriptstate!.$mood = "Tense";
        const tightAfter = await tight.send("fog");
        expect(tightAfter.texts.slice(0, 3)).toEqual(["Fall", "Mist", "Tense"]);
        expect(tightAfter.loreCache).not.toHaveProperty("reason");
        expect(tightAfter.memoryPlacement).toMatchObject({ action: "reused" });
        expect(tightAfter.memorySnapshot?.compactionCount).toBe(0);
        expect(tightAfter.memorySnapshot?.prefixItems.map((item) => item.id)).not.toContain("sq");
        expect(tightAfter.texts.join("\n")).not.toContain("Squeezed");
        expect(tightAfter.report.memory?.coverage).toBe("covered");
        expect(tightAfter.report.memory?.gapTokens).toBe(0);
    });

    it("keeps lorebook and memory reused when an intervening prompt only adds discarded trailing whitespace", async () => {
        const h = makeHarness({
            template: [prefixNote, loreCard, betweenNote, memoryCard, beforeLast, dynamic, last],
            lore: [loreEntry("Mist")],
            pages: [ada],
        });
        await h.send("fog");
        h.setPages([ada, ben]);
        h.setStage(["ben"]);
        const before = await h.send("fog");
        expect(before.loreCache).not.toHaveProperty("reason");
        expect(before.memoryPlacement).toMatchObject({ action: "reused", staged: true });

        h.chat.scriptstate!.$mood = "Calm ";
        const after = await h.send("fog");
        expect(after.texts).toEqual(before.texts);
        expect(after.texts.slice(0, 3)).toEqual(["Fall", "Mist", "Calm"]);
        expect(after.loreCache).not.toHaveProperty("reason");
        expect(after.memoryPlacement).toMatchObject({ action: "reused", staged: true });
        expect(after.memorySnapshot?.prefixItems.map((item) => item.id)).not.toContain("ben");
        expect(after.report.memory?.coverage).toBe("covered");
        expect(after.report.memory?.gapTokens).toBe(0);
    });

    it.each(["off", "split"] as const)(
        "does not promote pending memory on intervening prompt change when loreCacheMode is %s",
        async (loreCacheMode) => {
            const h = makeHarness({
                template: [prefixNote, loreCard, betweenNote, memoryCard, beforeLast, dynamic, last],
                loreCacheMode,
                lore: [loreEntry("Mist")],
                pages: [ada],
            });
            await h.send("fog");
            h.setPages([ada, ben]);
            h.setStage(["ben"]);
            const before = await h.send("fog");
            expect(before.memoryPlacement).toMatchObject({ action: "reused", staged: true });

            h.chat.scriptstate!.$mood = "Tense";
            const after = await h.send("fog");
            expect(after.texts).toContain("Tense");
            expect(after.memoryPlacement).toMatchObject({ action: "reused", staged: true });
            expect(after.memorySnapshot?.prefixItems.map((item) => item.id)).not.toContain("ben");
            expect(after.report.memory?.coverage).toBe("covered");
            expect(after.report.memory?.gapTokens).toBe(0);
            if (loreCacheMode === "off") {
                expect(after.loreCache).toBeUndefined();
            } else {
                expect(after.loreCache?.mode).toBe("split");
                expect(after.loreCache).not.toHaveProperty("reason");
            }
        },
    );

    it("does not promote pending memory on intervening prompt change with implicit longTerm placement", async () => {
        const h = makeHarness({
            template: [prefixNote, loreCard, betweenNote, beforeLast, dynamic, last],
            lore: [loreEntry("Mist")],
            pages: [ada],
        });
        await h.send("fog");
        h.setPages([ada, ben]);
        h.setStage(["ben"]);
        const before = await h.send("fog");
        const loreBytes = JSON.stringify(before.formated[1]);
        expect(before.loreCache).not.toHaveProperty("reason");
        expect(before.memoryPlacement).toMatchObject({ action: "reused", staged: true });

        h.chat.scriptstate!.$mood = "Tense";
        const after = await h.send("fog");
        expect(after.loreCache).not.toHaveProperty("reason");
        expect(JSON.stringify(after.formated[1])).toBe(loreBytes);
        expect(after.texts[2]).toBe("Tense");
        expect(after.memoryPlacement).toMatchObject({ action: "reused", staged: true });
        expect(after.memorySnapshot?.prefixItems.map((item) => item.id)).not.toContain("ben");
        expect(after.texts.some((text) => text.startsWith("<Previous Conversation>"))).toBe(true);
        expect(after.report.memory?.coverage).toBe("covered");
        expect(after.report.memory?.gapTokens).toBe(0);
    });

    it("skips late coalesce at memory card after history was emitted while keeping history and report consistent", async () => {
        const h = makeHarness({
            template: [prefixNote, loreCard, beforeLast, betweenNote, memoryCard, dynamic, last],
            lore: [loreEntry("Mist")],
            pages: [ada],
            firstMessageDisabled: true,
            messages: [{ chatId: "u2", role: "user", data: "fog" }],
        });
        // Turn 1 has no history before memoryCard, so precedingPrefixHash is committed.
        const t1 = await h.send("fog");
        expect(t1.loreCache?.mode).toBe("snapshot");
        expect(t1.memorySnapshot?.precedingPrefixHash).toBeDefined();

        // Turn 2 emits history before memoryCard and changes betweenNote with ben staged: late coalesce must skip.
        h.chat.message.unshift(
            { chatId: "u1", role: "user", data: "earlier" },
            { chatId: "a1", role: "char", data: "reply1" },
        );
        h.setPages([ada, ben]);
        h.setStage(["ben"]);
        h.chat.scriptstate!.$mood = "Tense";
        const t2 = await h.send("fog");
        expect(t2.loreCache).not.toHaveProperty("reason");
        expect(t2.memoryPlacement).toMatchObject({ action: "reused", staged: true });
        expect(t2.memorySnapshot?.prefixItems.map((item) => item.id)).not.toContain("ben");
        expect(t2.texts.slice(0, 5)).toEqual(["Fall", "Mist", "earlier", "reply1", "Tense"]);
        expect(t2.texts[5]).toContain("Lighthouse keeper");
        expect(t2.texts[5]).not.toContain("Harbor pilot");
        expect(t2.texts.at(-1)).toBe("fog");
        expect(t2.report.memory?.coverage).toBe("covered");
        expect(t2.report.memory?.gapTokens).toBe(0);
    });

    it("preserves pre-chat coalescing and own memory rebuilds when chat precedes memory", async () => {
        const cora = charPage("cora", "Cora", "Dock pilot", "auto");
        const h = makeHarness({
            template: [prefixNote, loreCard, beforeLast, memoryCard, dynamic, last],
            lore: [loreEntry("Mist", { id: "mist" })],
            pages: [ada],
        });
        const t1 = await h.send("fog");
        expect(t1.loreCache?.mode).toBe("snapshot");
        expect(t1.loreCache?.reason).toBe("initial");
        expect(t1.memoryPlacement?.action).toBe("initial");

        // Pre-chat coalesce via lorebook body change (pre-loop loreCardChanged).
        h.setPages([ada, ben]);
        h.setStage(["ben"]);
        const stagedBen = await h.send("fog");
        expect(stagedBen.memoryPlacement).toMatchObject({ action: "reused", staged: true });

        h.setLore([loreEntry("Dense Mist", { id: "mist-2" })]);
        const onLoreChange = await h.send("fog");
        expect(onLoreChange.loreCache?.reason).toBe("entryChanged");
        expect(onLoreChange.memoryPlacement).toMatchObject({ action: "rebuilt", reason: "longTerm_flush" });
        expect(onLoreChange.memorySnapshot?.prefixItems.map((item) => item.id)).toContain("ben");
        expect(onLoreChange.texts.join("\n").match(/Harbor pilot/g)?.length ?? 0).toBe(1);
        expect(onLoreChange.report.memory?.coverage).toBe("covered");
        expect(onLoreChange.report.memory?.gapTokens).toBe(0);

        // Pre-chat coalesce via preceding prefix change before loreCard (case "lorebook" runs before case "chat").
        h.setPages([ada, ben, cora]);
        h.setStage(["ben", "cora"]);
        const stagedCora = await h.send("fog");
        expect(stagedCora.memoryPlacement).toMatchObject({ action: "reused", staged: true });

        h.chat.scriptstate!.$season = "Winter";
        const onPrefixChange = await h.send("fog");
        expect(onPrefixChange.loreCache?.reason).toBe("prefixChanged");
        expect(onPrefixChange.memoryPlacement).toMatchObject({ action: "rebuilt", reason: "longTerm_flush" });
        expect(onPrefixChange.memorySnapshot?.prefixItems.map((item) => item.id)).toContain("cora");
        expect(onPrefixChange.texts[0]).toBe("Winter");
        expect(onPrefixChange.texts.join("\n").match(/Dock pilot/g)?.length ?? 0).toBe(1);
        expect(onPrefixChange.report.memory?.coverage).toBe("covered");
        expect(onPrefixChange.report.memory?.gapTokens).toBe(0);

        // Memory's own rebuild on longTerm_changed still works while keeping front lorebook reused.
        h.setPages([charPage("ada", "Ada", "Harbor master", "always"), ben, cora]);
        const onOwnChange = await h.send("fog");
        expect(onOwnChange.loreCache).not.toHaveProperty("reason");
        expect(onOwnChange.memoryPlacement).toMatchObject({ action: "rebuilt", reason: "longTerm_changed" });
        expect(onOwnChange.texts.join("\n")).toContain("Harbor master");
        expect(onOwnChange.texts.join("\n")).not.toContain("Lighthouse keeper");
        expect(onOwnChange.report.memory?.coverage).toBe("covered");
        expect(onOwnChange.report.memory?.gapTokens).toBe(0);

        // Memory's own TTL expiry rebuild still works alongside lorebook expiry.
        const onExpiry = await h.send("fog", { elapsed: 300_001 });
        expect(onExpiry.loreCache?.reason).toBe("expired");
        expect(onExpiry.memoryPlacement).toMatchObject({ action: "rebuilt", reason: "ttl_expired" });
        expect(onExpiry.report.memory?.coverage).toBe("covered");
        expect(onExpiry.report.memory?.gapTokens).toBe(0);
    });
});

describe("released lore budget during memory reselection", () => {
    const ada = charPage("ada", "Ada", "Lighthouse keeper", "always");
    for (const [order, cards] of [
        ["memory first", [memoryCard, loreCard]],
        ["lore first", [loreCard, memoryCard]],
        ["lore first with a new user-role entry", [loreCard, memoryCard]],
    ] as const) {
        it(`restores newly fitting history immediately with ${order}`, async () => {
            const oldText = "OLD" + "x".repeat(780);
            const h = makeHarness({
                template: [prefixNote, ...cards, beforeLast, dynamic, last],
                lore: [loreEntry("M".repeat(300)), loreEntry("@@role user\nAsk", { key: "ask" })],
                pages: [ada, charPage("x", "Jack", "J".repeat(225), "auto")],
                stage: ["x"],
                maxContext: 1300,
                messages: [
                    { chatId: "u1", role: "user", data: oldText },
                    { chatId: "a1", role: "char", data: "ok" },
                    { chatId: "u2", role: "user", data: "two" },
                    { chatId: "a2", role: "char", data: "reply" },
                    { chatId: "u3", role: "user", data: "fog" },
                ],
            });
            await h.send("fog");
            h.setStage([]);
            const retained = await h.send("dry");
            expect(retained.loreCache?.retained).toBeGreaterThan(0);
            expect(retained.memorySnapshot?.prefixItems.map((item) => item.id)).toContain("x");
            expect(retained.texts).not.toContain(oldText);
            h.chat.scriptstate!.$season = "Cold";
            const message = order.includes("new") ? "ask" : "dry";
            const changed = await h.send(message);
            const repeated = await h.send(message);
            expect(changed.loreCache?.reason).toBe("prefixChanged");
            expect(changed.loreCache?.retained).toBe(0);
            expect(changed.memorySnapshot?.prefixItems.map((item) => item.id)).not.toContain("x");
            expect(changed.texts.join("\n")).not.toContain("M".repeat(300));
            expect(changed.texts.join("\n")).not.toContain("J".repeat(225));
            if (order.includes("new")) {
                expect(changed.texts).toContain("Ask");
            }
            expect(repeated.texts).toContain(oldText);
            expect(repeated.report.memory?.gapTokens).toBe(0);
            expect(changed.texts.filter((text) => text === oldText)).toHaveLength(1);
            expect(changed.texts.indexOf(oldText)).toBeLessThan(changed.texts.indexOf("ok"));
            expect(changed.texts.indexOf("ok")).toBeLessThan(changed.texts.indexOf("two"));
            expect(changed.report.memory?.coverage).toBe("covered");
            expect(changed.report.memory?.gapTokens).toBe(0);
        });
    }

    it("restores newly fitting history immediately with implicit longTerm and a new user-role lore entry", async () => {
        const oldText = "OLD" + "x".repeat(780);
        const h = makeHarness({
            template: [prefixNote, loreCard, beforeLast, dynamic, last],
            lore: [loreEntry("M".repeat(300)), loreEntry("@@role user\nAsk", { key: "ask" })],
            pages: [ada, charPage("x", "Jack", "J".repeat(225), "auto")],
            stage: ["x"],
            maxContext: 1300,
            messages: [
                { chatId: "u1", role: "user", data: oldText },
                { chatId: "a1", role: "char", data: "ok" },
                { chatId: "u2", role: "user", data: "two" },
                { chatId: "a2", role: "char", data: "reply" },
                { chatId: "u3", role: "user", data: "fog" },
            ],
        });
        await h.send("fog");
        h.setStage([]);
        const retained = await h.send("dry");
        expect(retained.loreCache?.retained).toBeGreaterThan(0);
        expect(retained.texts).not.toContain(oldText);

        h.chat.scriptstate!.$season = "Cold";
        const changed = await h.send("ask");
        expect(changed.loreCache?.reason).toBe("prefixChanged");
        expect(changed.loreCache?.retained).toBe(0);
        expect(changed.texts).toContain("Ask");
        expect(changed.texts.join("\n")).not.toContain("M".repeat(300));
        expect(changed.texts.join("\n")).not.toContain("J".repeat(225));
        expect(changed.texts.join("\n")).not.toContain("<Previous Conversation><Previous Conversation>");
        expect(changed.texts.filter((text) => text === oldText)).toHaveLength(1);
        expect(changed.texts.indexOf(oldText)).toBeLessThan(changed.texts.indexOf("ok"));
        expect(changed.report.memory?.coverage).toBe("covered");
        expect(changed.report.memory?.gapTokens).toBe(0);
    });

    describe.each([
        ["memory first", [memoryCard, loreCard]],
        ["lore first", [loreCard, memoryCard]],
    ] as const)("merged snapshot lore with %s", (_order, cards) => {
        it.each([
            { startEntries: 0, protectedOnly: false },
            { startEntries: 4, protectedOnly: false },
            { startEntries: 0, protectedOnly: true },
            { startEntries: 3, protectedOnly: true },
        ])(
            "preserves history across a rebuild and reuse ($startEntries extra entries, protectedOnly=$protectedOnly)",
            async ({ startEntries, protectedOnly }) => {
                const oldText = "OLD" + "y".repeat(60);
                const protectedText = protectedOnly
                    ? "protected-" + "z".repeat(520)
                    : "protected-turn-" + "p".repeat(430);
                const h = makeHarness({
                    template: [prefixNote, ...cards, beforeLast, dynamic, last],
                    lore: [
                        loreEntry("Mist", { alwaysActive: true }),
                        ...Array.from({ length: startEntries }, (_, i) =>
                            loreEntry("K", { id: `keep-${i}`, alwaysActive: true, insertorder: 110 + i }),
                        ),
                        ...Array.from({ length: 25 }, (_, i) =>
                            loreEntry(`G${i}`, { id: `grow-${i}`, key: "grow", insertorder: 100 - i }),
                        ),
                        loreEntry("Fresh", { key: "fresh", id: "fresh" }),
                    ],
                    pages: [ada],
                    maxContext: 1000,
                    windowTurns: 1,
                    firstMessageDisabled: true,
                    messages: [
                        ...(protectedOnly
                            ? []
                            : [
                                  { chatId: "u1", role: "user" as const, data: oldText },
                                  { chatId: "a1", role: "char" as const, data: "ok" },
                              ]),
                        { chatId: "u2", role: "user", data: protectedText },
                        { chatId: "a2", role: "char", data: protectedOnly ? "reply" : "protected-reply" },
                        { chatId: "u3", role: "user", data: "fog" },
                    ],
                });
                await h.send("fog");
                await h.send("grow");

                h.chat.scriptstate!.$season = "Cold";
                const rebuilt = await h.send("grow fresh");
                expect(rebuilt.loreCache?.reason).toBe("prefixChanged");
                const reused = await h.send("grow fresh");
                expect(reused.loreCache?.reason).toBeUndefined();
                expect(reused.texts).toEqual(rebuilt.texts);

                for (const result of [rebuilt, reused]) {
                    expect(result.report.input).toBe((protectedOnly ? 929 : 925) + 3 * startEntries);
                    expect(result.report.input + result.report.maxResponse).toBeLessThanOrEqual(
                        result.report.maxContext,
                    );
                    expect(result.texts).toContain(protectedText);
                    expect(result.report.memory).toMatchObject({ coverage: "covered", gapTokens: 0 });
                    if (!protectedOnly) {
                        expect(result.texts).toContain(oldText);
                    }
                }
            },
        );
    });

    it("keeps history when system merging absorbs the lore overhead", async () => {
        const oldText = "OLD" + "y".repeat(60);
        const growEntries = Array.from({ length: 25 }, (_, i) =>
            loreEntry(`G${i}`, { key: "grow", id: `grow-${i}`, insertorder: 100 - i }),
        );
        const h = makeHarness({
            template: [prefixNote, memoryCard, loreCard, beforeLast, dynamic, last],
            lore: [
                loreEntry("Mist", { alwaysActive: true }),
                ...growEntries,
                loreEntry("Fresh", { key: "fresh", id: "fresh" }),
            ],
            pages: [ada],
            maxContext: 1000,
            windowTurns: 1,
            firstMessageDisabled: true,
            messages: [
                { chatId: "u1", role: "user", data: oldText },
                { chatId: "a1", role: "char", data: "ok" },
                { chatId: "u2", role: "user", data: "protected-turn-" + "p".repeat(430) },
                { chatId: "a2", role: "char", data: "protected-reply" },
                { chatId: "u3", role: "user", data: "fog" },
            ],
        });
        await h.send("fog");
        await h.send("grow");
        // Without prefixChanged, all 25 entries plus Fresh stay in one tail entry and u1 still fits.
        const inTail = await h.send("grow fresh", { skipCommit: true });
        expect(inTail.loreCache?.tail).toBeGreaterThan(0);
        expect(inTail.texts).toContain(oldText);
        expect(inTail.report.memory?.gapTokens).toBe(0);

        // On prefixChanged, the 25 settled entries move from tail into individual card messages while
        // Fresh stays in the tail, increasing unmerged lore count by +25, but system merging absorbs it.
        h.chat.scriptstate!.$season = "Cold";
        const grown = await h.send("grow fresh", { skipCommit: true });
        expect(grown.loreCache?.reason).toBe("prefixChanged");
        expect(grown.loreCache!.card + grown.loreCache!.tail).toBeGreaterThan(
            inTail.loreCache!.card + inTail.loreCache!.tail,
        );
        expect(grown.report.input + grown.report.maxResponse).toBeLessThanOrEqual(grown.report.maxContext);
        expect(grown.report.input).toBe(inTail.report.input);
        expect(grown.texts.filter((text) => text === oldText)).toHaveLength(1);
        expect(grown.texts.indexOf(oldText)).toBeLessThan(grown.texts.indexOf("ok"));
        expect(grown.texts.some((text) => text.startsWith("protected-turn-"))).toBe(true);
        expect(grown.texts).toContain("protected-reply");
        expect(grown.texts).toContain("grow fresh");
        expect(grown.texts.join("\n")).toContain("Fresh");
        expect(grown.texts.join("\n")).toContain("G0");
        expect(grown.report.memory).toMatchObject({ coverage: "covered", gapTokens: 0 });

        const tight = await h.send("grow fresh", { skipCommit: true, toolSchemaTokens: 80 });
        expect(tight.report.input + tight.report.maxResponse + 80).toBeLessThanOrEqual(tight.report.maxContext);
        expect(tight.texts).not.toContain(oldText);
        expect(tight.texts).toContain("protected-reply");
        expect(tight.texts).toContain("grow fresh");
        expect(tight.report.memory).toMatchObject({ coverage: "gap", gapTokens: 66 });

        const inserted = await h.send("grow fresh", {
            insertedMessages: [{ role: "system", content: "I".repeat(77) }],
        });
        expect(inserted.report.interceptions).toBe(80);
        expect(inserted.report.input + inserted.report.maxResponse + 80).toBeLessThanOrEqual(
            inserted.report.maxContext,
        );
        expect(inserted.texts).not.toContain(oldText);
        expect(inserted.report.memory).toMatchObject({ coverage: "gap", gapTokens: 66 });
    });

    it("keeps history in lore-first order when system merging absorbs the lore overhead", async () => {
        const oldText = "OLD" + "y".repeat(60);
        const growEntries = Array.from({ length: 25 }, (_, i) =>
            loreEntry(`G${i}`, { key: "grow", id: `grow-${i}`, insertorder: 100 - i }),
        );
        const h = makeHarness({
            template: [prefixNote, loreCard, memoryCard, beforeLast, dynamic, last],
            lore: [
                loreEntry("Mist", { alwaysActive: true }),
                ...growEntries,
                loreEntry("Fresh", { key: "fresh", id: "fresh" }),
            ],
            pages: [ada],
            maxContext: 1000,
            windowTurns: 1,
            firstMessageDisabled: true,
            messages: [
                { chatId: "u1", role: "user", data: oldText },
                { chatId: "a1", role: "char", data: "ok" },
                { chatId: "u2", role: "user", data: "protected-turn-" + "p".repeat(430) },
                { chatId: "a2", role: "char", data: "protected-reply" },
                { chatId: "u3", role: "user", data: "fog" },
            ],
        });
        await h.send("fog");
        await h.send("grow");
        const inTail = await h.send("grow fresh", { skipCommit: true });

        h.chat.scriptstate!.$season = "Cold";
        const grown = await h.send("grow fresh", { skipCommit: true });
        expect(grown.loreCache?.reason).toBe("prefixChanged");
        expect(grown.report.input).toBe(inTail.report.input);
        expect(grown.texts.filter((text) => text === oldText)).toHaveLength(1);
        expect(grown.report.memory).toMatchObject({ coverage: "covered", gapTokens: 0 });

        const tight = await h.send("grow fresh", { toolSchemaTokens: 80 });
        expect(tight.texts).not.toContain(oldText);
        expect(tight.report.memory).toMatchObject({ coverage: "gap", gapTokens: 66 });
    });

    it("enforces actual post-format overflow on non-merging models when lore grows", async () => {
        const oldText = "OLD" + "y".repeat(60);
        const growEntries = Array.from({ length: 25 }, (_, i) =>
            loreEntry(`G${i}`, { key: "grow", id: `grow-${i}`, insertorder: 100 - i }),
        );
        const h = makeHarness({
            template: [prefixNote, memoryCard, loreCard, beforeLast, dynamic, last],
            lore: [
                loreEntry("Mist", { alwaysActive: true }),
                ...growEntries,
                loreEntry("Fresh", { key: "fresh", id: "fresh" }),
            ],
            pages: [ada],
            aiModel: "gemini-2.5-pro",
            maxContext: 1000,
            windowTurns: 1,
            firstMessageDisabled: true,
            messages: [
                { chatId: "u1", role: "user", data: oldText },
                { chatId: "a1", role: "char", data: "ok" },
                { chatId: "u2", role: "user", data: "protected-turn-" + "p".repeat(430) },
                { chatId: "a2", role: "char", data: "protected-reply" },
                { chatId: "u3", role: "user", data: "fog" },
            ],
        });
        await h.send("fog");
        await h.send("grow");
        const inTail = await h.send("grow fresh", { skipCommit: true });
        expect(inTail.texts).toContain(oldText);

        h.chat.scriptstate!.$season = "Cold";
        // Without system merging, +25 card framing tokens are real, yet 925 + 25 + 10 = 960 still fits.
        const grown = await h.send("grow fresh", { skipCommit: true });
        expect(grown.loreCache?.reason).toBe("prefixChanged");
        expect(grown.report.input).toBe(inTail.report.input + 25);
        expect(grown.texts.filter((text) => text === oldText)).toHaveLength(1);
        expect(grown.report.memory).toMatchObject({ coverage: "covered", gapTokens: 0 });

        // Adding 45 tool-schema tokens pushes 950 + 10 + 45 = 1005 > 1000, trimming u1 accurately.
        const tight = await h.send("grow fresh", { toolSchemaTokens: 45 });
        expect(tight.report.input + tight.report.maxResponse + 45).toBeLessThanOrEqual(tight.report.maxContext);
        expect(tight.texts).not.toContain(oldText);
        expect(tight.report.memory).toMatchObject({ coverage: "gap", gapTokens: 66 });
    });

    it("rejects protected history only on actual overflow after system merging", async () => {
        const protectedMsg = "protected-" + "z".repeat(520);
        const growEntries = Array.from({ length: 25 }, (_, i) =>
            loreEntry(`G${i}`, { key: "grow", id: `grow-${i}`, insertorder: 100 - i }),
        );
        const h = makeHarness({
            template: [prefixNote, memoryCard, loreCard, beforeLast, dynamic, last],
            lore: [
                loreEntry("Mist", { alwaysActive: true }),
                ...growEntries,
                loreEntry("Fresh", { key: "fresh", id: "fresh" }),
            ],
            pages: [ada],
            maxContext: 1000,
            windowTurns: 1,
            firstMessageDisabled: true,
            messages: [
                { chatId: "u2", role: "user", data: protectedMsg },
                { chatId: "a2", role: "char", data: "reply" },
                { chatId: "u3", role: "user", data: "fog" },
            ],
        });
        await h.send("fog");
        await h.send("grow");
        const inTail = await h.send("grow fresh", { skipCommit: true });
        expect(inTail.texts).toContain(protectedMsg);

        h.chat.scriptstate!.$season = "Cold";
        const fits = await h.send("grow fresh", { skipCommit: true });
        expect(fits.loreCache?.reason).toBe("prefixChanged");
        expect(fits.texts).toContain(protectedMsg);
        expect(fits.texts.join("\n")).toContain("Fresh");
        expect(fits.report.input).toBe(inTail.report.input);
        const overflow = await h.sendRaw("grow fresh", { toolSchemaTokens: 80 });
        expect(overflow.type).toBe("error");
        const insertedOverflow = await h.sendRaw("grow fresh", {
            insertedMessages: [{ role: "system", content: "I".repeat(77) }],
        });
        expect(insertedOverflow.type).toBe("error");
    });
});

describe("oversized pending candidates across loreCacheMode", () => {
    const ada = charPage("ada", "Ada", "Lighthouse keeper", "always");

    for (const loreCacheMode of ["off", "split"] as const) {
        it(`keeps longTerm reused without admitting an over-budget auto character in loreCacheMode=${loreCacheMode}`, async () => {
            const huge = charPage("huge", "Colossus", "x".repeat(5000), "auto");
            const affordableFlush = charPage("ben", "Ben", "H".repeat(900), "auto");
            const h = makeHarness({
                template: [prefixNote, loreCard, memoryCard, beforeLast, dynamic, last],
                lore: [loreEntry("Mist")],
                pages: [ada],
                loreCacheMode,
            });
            const first = await h.send("fog");
            expect(first.memoryPlacement?.action).toBe("initial");
            expect(first.memorySnapshot?.prefixItems.map((item) => item.id)).toContain("ada");

            h.setPages([ada, huge]);
            h.setStage(["huge"]);
            const second = await h.send("fog");
            expect(second.memoryPlacement?.action).toBe("reused");
            expect(second.memorySnapshot?.prefixItems.map((item) => item.id)).toEqual(["ada"]);
            expect(second.texts.join("\n")).not.toContain("x".repeat(5000));

            // Affordable candidates still trigger memory's own flush threshold.
            h.setPages([ada, huge, affordableFlush]);
            h.setStage(["huge", "ben"]);
            const flushed = await h.send("fog");
            expect(flushed.memoryPlacement).toMatchObject({ action: "rebuilt", reason: "longTerm_flush" });
            expect(flushed.memorySnapshot?.prefixItems.map((item) => item.id)).toContain("ben");
            expect(flushed.memorySnapshot?.prefixItems.map((item) => item.id)).not.toContain("huge");

            // Estimated cache TTL expiry still rebuilds as before.
            const expired = await h.send("fog", { elapsed: 300_001 });
            expect(expired.memoryPlacement).toMatchObject({ action: "rebuilt", reason: "ttl_expired" });
        });
    }
});

describe("prefix change with a long protected message", () => {
    for (const [order, cards] of [
        ["memory first", [memoryCard, loreCard]],
        ["lore first", [loreCard, memoryCard]],
    ] as const) {
        it(`releases both retained items before rejecting a send with ${order}`, async () => {
            const oldText = "OLD" + "o".repeat(100);
            const h = makeHarness({
                template: [prefixNote, ...cards, beforeLast, dynamic, last],
                lore: [loreEntry("M".repeat(300))],
                pages: [
                    charPage("ada", "Ada", "Lighthouse keeper", "always"),
                    charPage("x", "Jack", "J".repeat(225), "auto"),
                ],
                stage: ["x"],
                maxContext: 1300,
                messages: [
                    { chatId: "u1", role: "user", data: oldText },
                    { chatId: "a1", role: "char", data: "ok" },
                    { chatId: "u2", role: "user", data: "two" },
                    { chatId: "a2", role: "char", data: "reply" },
                    { chatId: "u3", role: "user", data: "fog" },
                ],
            });
            await h.send("fog");
            h.setStage([]);
            const retained = await h.send("dry");
            expect(retained.loreCache?.retained).toBeGreaterThan(0);
            expect(retained.memorySnapshot?.prefixItems.map((item) => item.id)).toContain("x");

            h.chat.scriptstate!.$season = "Cold";
            const text = "dry" + "y".repeat(870);
            const changed = await h.send(text, { skipCommit: true });
            expect(changed.loreCache?.reason).toBe("prefixChanged");
            expect(changed.loreCache?.retained).toBe(0);
            expect(changed.memorySnapshot?.prefixItems.map((item) => item.id)).toEqual(["ada"]);
            expect(changed.texts.join("\n")).toContain("Lighthouse keeper");
            expect(changed.texts.join("\n")).not.toContain("M".repeat(300));
            expect(changed.texts.join("\n")).not.toContain("J".repeat(225));
            expect(changed.texts.filter((t) => t === oldText)).toHaveLength(1);
            expect(changed.texts.indexOf(oldText)).toBeLessThan(changed.texts.indexOf("ok"));
            expect(changed.texts.filter((t) => t === text)).toHaveLength(1);
            expect(changed.texts.indexOf("reply")).toBeLessThan(changed.texts.indexOf(text));
            expect(changed.report.memory).toMatchObject({ coverage: "covered", gapTokens: 0 });

            await h.send("dry");
            const control = await h.send(text);
            expect(changed.texts).toEqual(control.texts);
            expect(changed.report.input).toBe(control.report.input);
        });

        it(`keeps snapshots intact and rejects without resetting when prefix is unchanged (${order})`, async () => {
            const oldText = "OLD" + "o".repeat(100);
            const h = makeHarness({
                template: [prefixNote, ...cards, beforeLast, dynamic, last],
                lore: [loreEntry("M".repeat(300))],
                pages: [
                    charPage("ada", "Ada", "Lighthouse keeper", "always"),
                    charPage("x", "Jack", "J".repeat(225), "auto"),
                ],
                stage: ["x"],
                maxContext: 1300,
                messages: [
                    { chatId: "u1", role: "user", data: oldText },
                    { chatId: "a1", role: "char", data: "ok" },
                    { chatId: "u2", role: "user", data: "two" },
                    { chatId: "a2", role: "char", data: "reply" },
                    { chatId: "u3", role: "user", data: "fog" },
                ],
            });
            await h.send("fog");
            h.setStage([]);
            await h.send("dry");

            // Prefix stays "Fall": budget pressure alone must not drop retained lore or pinned memory.
            const rejected = await h.sendRaw("dry" + "y".repeat(870));
            expect(rejected.type).toBe("error");

            const followUp = await h.send("dry");
            expect(followUp.loreCache?.reason).toBeUndefined();
            expect(followUp.loreCache?.retained).toBeGreaterThan(0);
            expect(followUp.memoryPlacement?.action).toBe("reused");
            expect(followUp.memorySnapshot?.prefixItems.map((item) => item.id)).toContain("x");
        });

        it(`enforces overflow, required cap, and single-pass side effects on prefix change (${order})`, async () => {
            const oldText = "OLD" + "o".repeat(100);
            const h = makeHarness({
                template: [prefixNote, ...cards, beforeLast, dynamic, last],
                lore: [loreEntry("M".repeat(300))],
                pages: [
                    charPage("ada", "Ada", "Lighthouse keeper", "always"),
                    charPage("x", "Jack", "J".repeat(225), "auto"),
                ],
                stage: ["x"],
                maxContext: 1300,
                messages: [
                    { chatId: "u1", role: "user", data: oldText },
                    { chatId: "a1", role: "char", data: "ok" },
                    { chatId: "u2", role: "user", data: "two" },
                    { chatId: "a2", role: "char", data: "reply" },
                    { chatId: "u3", role: "user", data: "fog" },
                ],
            });
            await h.send("fog");
            h.setStage([]);
            await h.send("dry");

            const startTriggerSpy = vi.spyOn(h.host, "runStartTrigger");
            const loreSpy = vi.spyOn(h.host, "activateLore");
            const editRequestSpy = vi.spyOn(h.host, "runEditRequest");

            // Still overflows even after reclaiming both Jack and retained lore -> error, snapshots untouched.
            h.chat.scriptstate!.$season = "Cold";
            const stillOver = await h.sendRaw("dry" + "y".repeat(1300));
            expect(stillOver.type).toBe("error");
            expect(startTriggerSpy).toHaveBeenCalledTimes(1);
            expect(loreSpy).toHaveBeenCalledTimes(1);
            expect(editRequestSpy).toHaveBeenCalledTimes(0);

            // Reverting to "Fall" proves the failed send did not mutate committed snapshots.
            h.chat.scriptstate!.$season = "Fall";
            const intact = await h.send("dry", { skipCommit: true });
            expect(intact.loreCache?.reason).toBeUndefined();
            expect(intact.loreCache?.retained).toBeGreaterThan(0);
            expect(intact.memorySnapshot?.prefixItems.map((item) => item.id)).toContain("x");

            // Required memory over cap still raises memoryRequiredOverCap on a prefix change.
            h.chat.scriptstate!.$season = "Cold";
            h.setPages([
                charPage("ada", "Ada", "Lighthouse keeper", "always"),
                charPage("huge-req", "Required", "R".repeat(5000), "always"),
                charPage("x", "Jack", "J".repeat(225), "auto"),
            ]);
            const overCap = await h.sendRaw("dry" + "y".repeat(870));
            expect(overCap).toMatchObject({ type: "alert", code: "memoryRequiredOverCap" });

            // Successful reclamation runs triggers, lore activation, and editRequest exactly once.
            h.setPages([
                charPage("ada", "Ada", "Lighthouse keeper", "always"),
                charPage("x", "Jack", "J".repeat(225), "auto"),
            ]);
            startTriggerSpy.mockClear();
            loreSpy.mockClear();
            editRequestSpy.mockClear();
            const ok = await h.send("dry" + "y".repeat(870), { skipCommit: true });
            expect(ok.report.memory).toMatchObject({ coverage: "covered", gapTokens: 0 });
            expect(startTriggerSpy).toHaveBeenCalledTimes(1);
            expect(loreSpy).toHaveBeenCalledTimes(1);
            expect(editRequestSpy).toHaveBeenCalledTimes(1);
        });
    }

    it("releases both retained items before rejecting a send with implicit longTerm memory", async () => {
        const oldText = "OLD" + "o".repeat(100);
        const h = makeHarness({
            template: [prefixNote, loreCard, beforeLast, dynamic, last],
            lore: [loreEntry("M".repeat(300))],
            pages: [
                charPage("ada", "Ada", "Lighthouse keeper", "always"),
                charPage("x", "Jack", "J".repeat(225), "auto"),
            ],
            stage: ["x"],
            maxContext: 1300,
            messages: [
                { chatId: "u1", role: "user", data: oldText },
                { chatId: "a1", role: "char", data: "ok" },
                { chatId: "u2", role: "user", data: "two" },
                { chatId: "a2", role: "char", data: "reply" },
                { chatId: "u3", role: "user", data: "fog" },
            ],
        });
        await h.send("fog");
        h.setStage([]);
        const retained = await h.send("dry");
        expect(retained.loreCache?.retained).toBeGreaterThan(0);
        expect(retained.memorySnapshot?.prefixItems.map((item) => item.id)).toContain("x");

        h.chat.scriptstate!.$season = "Cold";
        const text = "dry" + "y".repeat(870);
        const changed = await h.send(text, { skipCommit: true });
        expect(changed.loreCache?.reason).toBe("prefixChanged");
        expect(changed.loreCache?.retained).toBe(0);
        expect(changed.memorySnapshot?.prefixItems.map((item) => item.id)).toEqual(["ada"]);
        expect(changed.texts.join("\n")).toContain("Lighthouse keeper");
        expect(changed.texts.join("\n")).not.toContain("M".repeat(300));
        expect(changed.texts.join("\n")).not.toContain("J".repeat(225));
        expect(changed.texts.filter((t) => t === oldText)).toHaveLength(1);
        expect(changed.texts.filter((t) => t === text)).toHaveLength(1);
        expect(changed.report.memory).toMatchObject({ coverage: "covered", gapTokens: 0 });

        await h.send("dry");
        const control = await h.send(text);
        expect(changed.texts).toEqual(control.texts);
        expect(changed.report.input).toBe(control.report.input);
    });

    it("prunes duplicated volatile evidence excerpts when lore shrinkage restores a trimmed raw message", async () => {
        const u1Text = "lantern harbor signal " + "w".repeat(600);
        const h = makeHarness({
            template: [prefixNote, memoryCard, betweenNote, loreCard, beforeLast, dynamic, last],
            lore: [loreEntry("L".repeat(800))],
            pages: [charPage("ada", "Ada", "Lighthouse keeper", "always")],
            maxContext: 1620,
            firstMessageDisabled: true,
            messages: [
                { chatId: "u1", role: "user", data: u1Text },
                { chatId: "a1", role: "char", data: "x" },
                { chatId: "u2", role: "user", data: "y" },
                { chatId: "a2", role: "char", data: "z" },
                { chatId: "u3", role: "user", data: "fog lantern harbor signal" },
            ],
        });
        h.host.db.hypaV3Presets[0].settings.memoryTokensRatio = 0.8;
        h.host.db.hypaV3Presets[0].settings.structured!.laneTargets!.evidence = 500;

        const first = await h.send("fog lantern harbor signal");
        expect(first.texts).not.toContain(u1Text);
        expect(first.report.memory?.items?.some((item) => item.lane === "evidence" && item.id === "u1")).toBe(true);
        const emittedLongTerm = first.texts.find((text) => text.includes("Lighthouse keeper"));
        expect(emittedLongTerm).toBeDefined();

        h.chat.scriptstate!.$mood = "Stormy";
        const second = await h.send("dry lantern harbor signal");
        expect(second.loreCache?.reason).toBe("prefixChanged");
        expect(second.texts.filter((text) => text === u1Text)).toHaveLength(1);
        expect(second.report.memory?.items?.some((item) => item.lane === "evidence" && item.id === "u1")).toBe(false);
        expect(second.texts.some((text) => text.includes("Original messages:"))).toBe(false);
        expect(second.texts.find((text) => text.includes("Lighthouse keeper"))).toBe(emittedLongTerm);
    });

    it("keeps a stable precedingPrefixHash before an explicit memory card across empty-to-populated memory transitions", async () => {
        const trailingStatic: PromptItem = { type: "plain", role: "system", type2: "normal", text: "System header   " };
        const h = makeHarness({
            template: [loreCard, trailingStatic, memoryCard, beforeLast, dynamic, last],
            lore: [loreEntry("Coastal fog rolls in.")],
            pages: [],
        });

        const emptyTurn = await h.send("fog");
        expect(emptyTurn.memorySnapshot?.precedingPrefixHash).toBeDefined();

        h.setPages([charPage("ada", "Ada", "Lighthouse keeper", "always")]);
        const populatedTurn = await h.send("fog");
        expect(populatedTurn.memorySnapshot?.precedingPrefixHash).toBe(emptyTurn.memorySnapshot?.precedingPrefixHash);
        expect(populatedTurn.memorySnapshot?.coalescedMaintenance).toBeUndefined();
        expect(populatedTurn.loreCache?.reason).toBeUndefined();
    });
});
