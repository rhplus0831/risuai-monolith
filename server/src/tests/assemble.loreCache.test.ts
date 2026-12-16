// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import type { loreBook } from "../../../shared/database.ts";
import { createHypaV3Preset } from "../../../shared/hypaV3Presets.ts";
import { activateLore } from "../../../shared/lore/activation.ts";
import type { OpenAIChat } from "../../../shared/openai.ts";
import { loreCacheApplies, type PromptItem } from "../../../shared/prompt.ts";
import { assemblePrompt } from "../prompt/assemble.ts";
import {
    CHAT_CARD,
    contextAssembly,
    countPromptTokens,
    fiveMessages,
    selectOnlyJob,
    type Options,
} from "./assembleHarness.ts";

afterEach(() => vi.restoreAllMocks());

const card: PromptItem = { type: "lorebook" };
const dynamic: PromptItem = { type: "dynamic" };
const beforeLast: PromptItem = { type: "chat", rangeStart: 0, rangeEnd: -1 };
const last: PromptItem = { type: "chat", rangeStart: -1, rangeEnd: "end" };
const template = [card, beforeLast, dynamic, last];
const split = { loreCacheMode: "split" };
const question = { chatId: "u", data: "bell" };
const tail = "<Active Lorebook Entries>\nChime\n</Active Lorebook Entries>";

function entry(content: string, fields: Partial<loreBook> = {}): loreBook {
    return {
        key: "bell",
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

const keyword = entry("Chime");
const tower = entry("Tower", { alwaysActive: true, insertorder: 200 });

/** Run the real activation against the same messages assembly sends, with one token per character. */
function assembly(entries = [keyword], options: Partial<Options> = {}, budget = 1000) {
    const result = contextAssembly({ messages: [question], template, promptSettings: split, ...options });
    const { host, chat } = result;
    const vars = new Map<string, string>();
    host.activateLore = (settings) =>
        activateLore(
            {
                character: { name: host.owner.name, globalLore: entries },
                chat,
                moduleLorebooks: [],
                loreBookDepth: 10,
                loreBookToken: budget,
                userName: host.userName(),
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
    return result;
}

describe("lorebook prompt cache", () => {
    it("keeps the full prefix byte-identical when a keyword sorted before constant lore turns on and off", async () => {
        const { chat, run } = assembly([tower, keyword], {
            messages: [
                { chatId: "m1", data: "Where?" },
                { chatId: "m2", role: "char", data: "Here." },
                { ...question, data: "quiet" },
            ],
        });
        const before = await run();
        chat.message[2].data = "bell";
        const ringing = await run();
        chat.message[2].data = "silent";
        const after = await run();

        // Without a tail the prefix ends immediately before the user. Include all entry metadata.
        const prefix = before.formated.slice(0, -1);
        expect(before.texts).toEqual(["Tower", "Hi!", "Where?", "Here.", "quiet"]);
        expect(JSON.stringify(ringing.formated.slice(0, -2))).toBe(JSON.stringify(prefix));
        expect(ringing.formated.slice(-2)).toMatchObject([
            { role: "system", content: tail },
            { role: "user", content: "bell" },
        ]);
        expect(JSON.stringify(after.formated.slice(0, -1))).toBe(JSON.stringify(prefix));
        expect(after.texts.at(-1)).toBe("silent");
        expect(after.report.lore.cache).toEqual({ mode: "split", card: 8, retained: 0, tail: 0 });
    });

    it("leaves the original prompt and report intact for missing and unknown modes, and a first snapshot sends the same prompt", async () => {
        const { run } = assembly([keyword], { promptSettings: {} });
        const off = await run();
        expect(off.formated.map(({ role, content }) => [role, content])).toEqual([
            ["system", "Chime"],
            ["assistant", "Hi!"],
            ["user", "bell"],
        ]);
        expect(off.report.lore).not.toHaveProperty("cache");
        const unknown = await assembly([keyword], { promptSettings: { loreCacheMode: "unknown" } }).run();
        expect(unknown.formated).toStrictEqual(off.formated);
        expect(unknown.report).toStrictEqual(off.report);

        // Without a kept card, every active entry builds it in activation order, as with the setting off.
        const snapshot = await assembly([keyword], { promptSettings: { loreCacheMode: "snapshot" } }).run();
        expect(snapshot.formated).toStrictEqual(off.formated);
        const lorebook = off.report.sections.find((row) => row.kind === "lorebook")?.tokens;
        expect(snapshot.report.lore.cache).toEqual({
            mode: "snapshot",
            card: lorebook,
            retained: 0,
            tail: 0,
            reason: "initial",
        });
    });

    const excluded: [string, PromptItem[] | null][] = [
        ["no template", null],
        ["no dynamic card", [card, CHAT_CARD]],
        ["no lorebook", [CHAT_CARD, dynamic]],
        ["two lorebooks", [card, card, beforeLast, dynamic, last]],
        ["no chat", [card, dynamic]],
        ["lorebook after the first chat", [beforeLast, card, dynamic, last]],
        ["a cache point", [card, beforeLast, dynamic, last, { type: "cache", name: "Manual", depth: 1, role: "all" }]],
        ["a dynamic card in front of the lorebook", [dynamic, card, CHAT_CARD, dynamic]],
    ];

    async function expectOff(options: Partial<Options>) {
        const off = await assembly([keyword], { ...options, promptSettings: {} }).run();
        const result = await assembly([keyword], {
            ...options,
            promptSettings: { ...split, ignoreDynamicSlotPreference: true, ...options.promptSettings },
        }).run();
        expect(off.report.lore.active).toBe(1);
        expect(result.formated).toStrictEqual(off.formated);
        expect(result.report).toStrictEqual(off.report);
        expect(result.report.lore).not.toHaveProperty("cache");
    }

    it.each(excluded)("acts as Off with %s", async (_name, template) => {
        await expectOff({ template });
        // Missing templates and chat cards also have independent fallbacks in assembly.
        expect(loreCacheApplies(template)).toBe(false);
    });

    it("refuses lore-only legacy presets with no template when preferDynamicSlot is on and not opted out", async () => {
        const ctx = assembly([keyword], {
            template: null,
            promptSettings: { loreCacheMode: "snapshot" },
            db: { preferDynamicSlot: true },
        });
        const res = await assemblePrompt(ctx.host, {
            chatAdditonalTokens: 3,
            continue: false,
            generationId: "lore-legacy-mismatch",
            stageTimings: { stage1Duration: 0, stage2Duration: 0 },
        });
        expect(res).toMatchObject({ type: "alert", code: "dynamicSlotPreferenceMismatch" });
    });

    it("uses the preset only when it overrides the utility bot template", async () => {
        const character = { utilityBot: true };
        await expectOff({ character });
        const overridden = await assembly([keyword], {
            character,
            promptSettings: { ...split, utilOverride: true },
        }).run();
        expect(overridden.texts).toEqual(["Hi!", tail, "bell"]);
    });

    it("refuses sending when dynamic slot preference disagrees unless the prompt opts out", async () => {
        const missing = await assemblePrompt(
            assembly([keyword], { template: [card, CHAT_CARD], db: { preferDynamicSlot: true } }).host,
            {
                chatAdditonalTokens: 3,
                continue: false,
                generationId: "mismatch-missing",
                stageTimings: { stage1Duration: 0, stage2Duration: 0 },
            },
        );
        expect(missing).toMatchObject({ type: "alert", code: "dynamicSlotPreferenceMismatch" });

        const unexpected = await assemblePrompt(
            assembly([keyword], { template, db: { preferDynamicSlot: false } }).host,
            {
                chatAdditonalTokens: 3,
                continue: false,
                generationId: "mismatch-unexpected",
                stageTimings: { stage1Duration: 0, stage2Duration: 0 },
            },
        );
        expect(unexpected).toMatchObject({ type: "alert", code: "dynamicSlotPreferenceMismatch" });

        const optedOut = await assembly([keyword], {
            template,
            db: { preferDynamicSlot: false },
            promptSettings: { ...split, ignoreDynamicSlotPreference: true },
        }).run();
        expect(optedOut.texts).toEqual(["Hi!", tail, "bell"]);
    });

    describe("with a dynamic card", () => {
        const rule = (text: string): PromptItem => ({ type: "plain", type2: "normal", role: "system", text });
        const send = (template: PromptItem[], options: Partial<Options> = {}, entries = [keyword, tower]) =>
            assembly(entries, { template, messages: [{ chatId: "m", data: "Where?" }, question], ...options }).run();

        it.each([
            ["in front of the history", [card, dynamic, CHAT_CARD], ["Tower", tail, "Hi!", "Where?", "bell"]],
            ["between two chat cards", [card, beforeLast, dynamic, last], ["Tower", "Hi!", "Where?", tail, "bell"]],
            ["behind the history", [card, CHAT_CARD, dynamic], ["Tower", "Hi!", "Where?", "bell", tail]],
            [
                "at the first of two",
                [card, dynamic, CHAT_CARD, dynamic, rule("End")],
                ["Tower", tail, "Hi!", "Where?", "bell", "End"],
            ],
        ])("sends the tail %s, counted once", async (_name, template, expected) => {
            const { texts, report } = await send(template);
            expect(texts).toEqual(expected);
            expect(report.lore.cache).toEqual({ mode: "split", card: 8, retained: 0, tail: tail.length + 3 });
            expect(report.sections.find((row) => row.kind === "lorebook")?.tokens).toBe(8 + tail.length + 3);
        });

        it("sends the tail although the chat range omits the user turn", async () => {
            const { texts, report } = await send([card, beforeLast, dynamic]);
            expect(texts).toEqual(["Tower", "Hi!", "Where?", tail]);
            expect(report.lore.cache).toMatchObject({ mode: "split", tail: tail.length + 3 });
        });

        it("keeps the system entries on its sides apart with and without a tail, and only at the first one", async () => {
            const template = [card, rule("A"), dynamic, rule("B"), dynamic, rule("C"), CHAT_CARD];
            expect((await send(template)).texts.slice(0, 3)).toEqual(["Tower\n\nA", tail, "B\n\nC"]);
            expect((await send(template, {}, [tower])).texts.slice(0, 2)).toEqual(["Tower\n\nA", "B\n\nC"]);
        });

        // The depth counts from the end of the prompt without the tail, as it does without the card.
        it.each([
            [0, ["Tower", "Hi!", "Where?", tail, "bell", "Depth"]],
            [1, ["Tower", "Hi!", "Where?", "Depth", tail, "bell"]],
            [2, ["Tower", "Hi!", "Depth", "Where?", tail, "bell"]],
        ])("stays in its place with a character depth prompt at %i", async (depth, expected) => {
            const character = { depth_prompt: { depth, prompt: "Depth" } };
            expect((await send([card, beforeLast, dynamic, last], { character })).texts).toEqual(expected);
        });
    });

    it("keeps forced and unconditional lore in the card and moves gated or linked lore to the tail", async () => {
        const entries = [
            tower,
            entry("@@activate\nForced", { key: "absent" }),
            entry("@@exclude_keys bell\nAlways", { alwaysActive: true }),
            entry("@@activate\n@@exclude_keys_all bell\nAlso forced", { key: "absent" }),
            entry("@@probability 100\nChance", { alwaysActive: true }),
            entry("@@activate_only_every 2\nPeriodic", { alwaysActive: true }),
            entry("@@activate_only_after 1\nMinimum", { alwaysActive: true }),
            entry("@@dont_activate_after_match\nOnce", { alwaysActive: true, id: "once" }),
            entry("@@keep_activate_after_match\nKept", { id: "kept" }),
            entry("@@exclude_keys absent\nSome"),
            entry("@@exclude_keys_all absent, missing\nAll"),
            entry("Linked", { key: "absent", id: "parent" }),
            entry("", { key: "", mode: "child", id: "parent", alwaysActive: true }),
        ].map((item, insertorder) => ({ ...item, insertorder }));
        const { texts } = await assembly(entries).run();
        expect(texts).toEqual([
            "Tower\n\nForced\n\nAlways\n\nAlso forced",
            "Hi!",
            "<Active Lorebook Entries>\nChance\n\nPeriodic\n\nMinimum\n\nOnce\n\nKept\n\nSome\n\nAll\n\nLinked\n</Active Lorebook Entries>",
            "bell",
        ]);
    });

    it("preserves user and assistant lore, description positions, custom positions, injections, depth and end", async () => {
        const entries = [
            entry("@@role user\nAsk"),
            entry("@@role assistant\nAnswer", { comment: "reply" }),
            entry("@@inject_lore reply\n@@inject_prepend\nQuick"),
            entry("@@position pt_place\nSquare"),
            entry("@@inject_at main\n@@inject_replace slot\nMarket"),
            entry("@@position before_desc\nBefore"),
            entry("@@position after_desc\nAfter"),
            entry("@@position personality\nPersonality"),
            entry("@@position scenario\nScene"),
            entry("@@depth 1\nDeep"),
            entry("@@end\nLast"),
            keyword,
        ].map((item, insertorder) => ({ ...item, insertorder }));
        const { formated } = await assembly(entries, {
            character: { desc: "Portrait" },
            template: [
                card,
                { type: "plain", type2: "main", role: "system", text: "{{position::place}} slot" },
                { type: "description" },
                beforeLast,
                dynamic,
                last,
            ],
        }).run();
        expect(formated.map(({ role, content }) => [role, content])).toEqual([
            ["user", "Ask"],
            ["assistant", "Quick Answer"],
            ["system", "Square Market\n\nBefore\n\nPortrait\n\nAfter\n\nPersonality\n\nScene"],
            ["assistant", "Hi!"],
            ["system", "Deep"],
            ["system", tail],
            ["user", "bell"],
            ["system", "Last"],
        ]);
    });

    it.each([true, false])(
        "places the tail before the first user message with greeting enabled=%s",
        async (enabled) => {
            const { chat, run } = assembly();
            chat.firstMessageDisabled = !enabled;
            const { texts } = await run();
            expect(texts).toEqual([...(enabled ? ["Hi!"] : []), tail, "bell"]);
        },
    );

    it("places the tail at the dynamic slot on Continue, ahead of the continued reply", async () => {
        const { texts } = await assembly([keyword], {
            messages: [question, { chatId: "a", role: "char", data: "Ding" }],
        }).run({ continue: true, continueMessageId: "a" });
        expect(texts).toEqual(["Hi!", "bell", tail, "Ding", "[Continue the last response]"]);
    });

    it("keeps automatic markers before the tail with sendChatAsSystem", async () => {
        const messages = [...fiveMessages, { chatId: "a", data: "Listen", role: "char" as const }, question];
        const { formated } = await assembly([tower, keyword], {
            messages,
            db: { automaticCachePoint: true },
            promptSettings: { ...split, sendChatAsSystem: true },
        }).run();
        expect(formated.slice(-3)).toMatchObject([
            { content: "assistant: Listen" },
            { role: "system", content: tail },
            { role: "system", content: "user: bell" },
        ]);
        const markers = formated.flatMap((entry, index) => (entry.cachePoint ? [index] : []));
        expect(markers.some((index) => index > 0)).toBe(true);
        expect(markers.length).toBeLessThanOrEqual(4);
        expect(markers.at(-1)).toBeLessThan(formated.length - 2);
    });

    /** A Structured Memory send whose card holds one open thread, all of it volatile. */
    const threadMemory: Partial<Options> = {
        template: [card, { type: "memory" }, beforeLast, dynamic, last],
        hypaV3: true,
        maxContext: 4000,
        db: { memoryAlgorithmType: "structuredMemory" },
        memoryJob: {
            ...selectOnlyJob,
            structuredMemory: {
                ...selectOnlyJob.structuredMemory,
                records: () => ({
                    ...selectOnlyJob.structuredMemory.records(),
                    threads: [{ id: "task", title: "Find the key", who: [], state: "open" }],
                }),
            },
        },
    };

    it.each([
        ["the latest user", [card, { type: "memory" }, beforeLast, dynamic, last], ["Hi!", "tail", "memory", "bell"]],
        [
            "the history at a dynamic card",
            [card, { type: "memory" }, dynamic, CHAT_CARD],
            ["tail", "memory", "Hi!", "bell"],
        ],
    ] satisfies [string, PromptItem[], string[]][])(
        "puts one tail before volatile Structured Memory and %s",
        async (_name, template, expected) => {
            const { formated } = await assembly([keyword], { ...threadMemory, template }).run();
            const content: Record<string, unknown> = { tail, memory: expect.stringContaining("Find the key") };
            expect(formated.slice(-4).map((entry) => entry.content)).toEqual(
                expected.map((part) => content[part] ?? part),
            );
        },
    );

    it("counts a sent tail and volatile Structured Memory apart, and never the tail as memory", async () => {
        const copy = (entries: OpenAIChat[]): OpenAIChat[] => JSON.parse(JSON.stringify(entries));
        for (const editRequest of [undefined, copy]) {
            const { run, host } = assembly([keyword], { ...threadMemory, editRequest });
            const { formated, report } = await run();
            const [tailEntry, memoryEntry] = formated.slice(-3);
            expect(tailEntry.content).toBe(tail);
            expect(memoryEntry.content).toContain("Find the key");
            expect(report.lore.cache?.tail).toBe(await host.tokenizer.tokenizeChat(tailEntry));
            expect(report.memory?.dynamic).toBe(await host.tokenizer.tokenizeChat(memoryEntry));
        }

        // Without a dynamic slot (and with opt-out), Structured Memory stays in one card and lore cache stays off.
        const whole = await assembly([keyword], {
            ...threadMemory,
            template: [card, { type: "memory" }, CHAT_CARD],
            promptSettings: { ...split, ignoreDynamicSlotPreference: true },
        }).run();
        expect(whole.texts.join("\n")).toContain("Find the key");
        expect(whole.report.memory).toMatchObject({ kind: "structuredMemory", dynamic: 0 });
        expect(whole.report.lore).not.toHaveProperty("cache");
        const other = await assembly([keyword], { ...threadMemory, db: {} }).run();
        expect(other.texts.slice(-2)).toEqual([tail, "bell"]);
        expect(other.report.memory?.kind).toBe("hypaV3");
        expect(other.report.memory).not.toHaveProperty("dynamic");
    });

    it("counts the card and one trimmed, ordered, wrapped tail in the lorebook section", async () => {
        const { run, host } = assembly([
            entry("Second", { insertorder: 3 }),
            tower,
            entry("Blank", { insertorder: 2 }),
            entry("First", { insertorder: 1 }),
            entry("@@role user\nAsk", { insertorder: 300 }),
        ]);
        // Decorator parsing trims stored text. Rendering can introduce fresh whitespace.
        host.parse = (text) => {
            if (text === "Blank") return " \n ";
            return text === "First" || text === "Second" ? `  ${text}\n` : text;
        };
        const { report, formated, texts } = await run();
        expect(texts).toEqual([
            "Tower",
            "Ask",
            "Hi!",
            "<Active Lorebook Entries>\nFirst\n\nSecond\n</Active Lorebook Entries>",
            "bell",
        ]);
        const cardTokens = await countPromptTokens(host.tokenizer, formated.slice(0, 2));
        const tailTokens = await host.tokenizer.tokenizeChat(formated[3]);
        expect(report.sections.find((row) => row.kind === "lorebook")?.tokens).toBe(cardTokens + tailTokens);
        expect(report.lore.cache).toEqual({ mode: "split", card: cardTokens, retained: 0, tail: tailTokens });
        expect(report.input).toBe(await countPromptTokens(host.tokenizer, formated));
    });

    it("omits the tail and reports zero tail tokens when all moved text is blank", async () => {
        const { texts, report } = await assembly([tower, entry(" \n ")]).run();
        expect(texts).toEqual(["Tower", "Hi!", "bell"]);
        expect(report.lore.cache).toEqual({ mode: "split", card: 8, retained: 0, tail: 0 });
    });

    it("stops at the same lore budget before charging any wrapper tokens", async () => {
        const send = (promptSettings: Options["promptSettings"], budget: number) =>
            assemblePrompt(assembly([tower, keyword], { promptSettings }, budget).host, {
                chatAdditonalTokens: 3,
                continue: false,
                generationId: "budget",
                stageTimings: { stage1Duration: 0, stage2Duration: 0 },
                stopOverLoreBudget: true,
            });
        const off = await send({}, 5);
        expect(off).toMatchObject({
            type: "alert",
            code: "loreOverBudget",
            lore: {
                budgetUsed: 5,
                budget: 5,
                rejectedCount: 1,
                rejectedTokens: 5,
                rejected: [{ name: "bell", tokens: 5 }],
            },
        });
        expect(await send(split, 5)).toStrictEqual(off);
        // Both five-character texts fit exactly, even though the wrapped prompt costs more.
        expect(await send(split, 10)).toMatchObject({
            type: "prompt",
            generationInfo: { context: { lore: { budgetUsed: 10, rejectedCount: 0, active: 2 } } },
        });
    });
});
