// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseContextReport } from "../../../shared/contextReport.ts";
import type { loreBook } from "../../../shared/database.ts";
import { activateLore } from "../../../shared/lore/activation.ts";
import type { PromptItem } from "../../../shared/prompt.ts";
import { assemblePrompt } from "../prompt/assemble.ts";
import type { LoreSnapshot } from "../prompt/lorePlacement.ts";
import { CHAT_CARD, contextAssembly, countPromptTokens, type Options } from "./assembleHarness.ts";
import { createNodeCbsEvaluator } from "./cbsHost.ts";
import { memoryRecords } from "./memoryFixtures.ts";

afterEach(() => vi.restoreAllMocks());

const card: PromptItem = { type: "lorebook" };
const beforeLast: PromptItem = { type: "chat", rangeStart: 0, rangeEnd: -1 };
const dynamic: PromptItem = { type: "dynamic" };
const last: PromptItem = { type: "chat", rangeStart: -1, rangeEnd: "end" };
const template = [card, beforeLast, dynamic, last];
const tail = (...texts: string[]) =>
    "<Active Lorebook Entries>\n" + texts.join("\n\n") + "\n</Active Lorebook Entries>";

function entry(content: string, fields: Partial<loreBook> = {}): loreBook {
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

const mist = entry("Mist", { id: "mist" });
const cloud = entry("Cloud", { key: "rain", insertorder: 50 });

// Keep the same chat and commit each successful assembly at a controlled request time.
// The harness counts one token per character plus three per message.
function conversation(entries: loreBook[], options: Partial<Options> = {}, budget = 1000) {
    const { host, chat } = contextAssembly({
        messages: [{ chatId: "u", data: "" }],
        template,
        promptSettings: { loreCacheMode: "snapshot" },
        ...options,
    });
    const persona = { id: "p", name: "Ari", icon: "", personaPrompt: "" };
    chat.bindedPersona = persona.id;
    host.db.personas = [persona];
    host.db.characters = [{ ...host.owner, chats: [chat], chatPage: 0 }];
    host.parse = createNodeCbsEvaluator(host.db, { selectedCharID: 0 }).risuChatParser;
    const modules: loreBook[] = [];
    const vars = new Map<string, string>();
    host.activateLore = (settings) =>
        activateLore(
            {
                character: { name: host.owner.name, globalLore: entries },
                chat,
                moduleLorebooks: modules,
                loreBookDepth: 1,
                loreBookToken: budget,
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
    let previous: LoreSnapshot | undefined;
    let now = 1000;
    async function send(data: string, elapsed = 1) {
        chat.message.at(-1)!.data = data;
        now += elapsed;
        host.lorePlacement = { previous, now, ttlMs: 1000 };
        const result = await assemblePrompt(host, {
            chatAdditonalTokens: 3,
            continue: false,
            generationId: "lore",
            stageTimings: { stage1Duration: 0, stage2Duration: 0 },
            stopOverLoreBudget: true,
        });
        if (result.type !== "prompt") throw new Error(JSON.stringify(result));
        const { formated, lorePlacement } = result;
        if (lorePlacement) previous = { ...lorePlacement, committedAt: now };
        const report = result.generationInfo.context!;
        expect(parseContextReport(JSON.parse(JSON.stringify(report)))).toEqual(report);
        expect(report.input).toBe(await countPromptTokens(host.tokenizer, formated));
        const section = report.sections.find((row) => row.kind === "lorebook")?.tokens ?? 0;
        return {
            formated,
            texts: formated.map((chat) => chat.content),
            report,
            cache: report.lore.cache,
            section,
            lorePlacement,
        };
    }
    return { chat, host, persona, modules, send };
}

describe("lorebook snapshot assembly", () => {
    it("keeps the card byte-identical when a keyword turns off and a new one turns on", async () => {
        const entries = [
            entry("@@role user\nAsk", { alwaysActive: true, insertorder: 1 }),
            entry("@@role assistant\nReply", { alwaysActive: true, insertorder: 2 }),
            mist,
            cloud,
            entry("@@probability 100\nChance", { alwaysActive: true, insertorder: 200 }),
        ];
        const { send } = conversation(entries);
        const first = await send("fog");
        expect(first.formated.slice(0, 3)).toMatchObject([
            { role: "system", content: "Mist" },
            { role: "user", content: "Ask" },
            { role: "assistant", content: "Reply" },
        ]);
        const bytes = JSON.stringify(first.formated.slice(0, 3));
        expect(first.cache).toEqual({
            mode: "snapshot",
            reason: "initial",
            card: 21,
            retained: 0,
            tail: tail("Chance").length + 3,
        });
        for (const [message, moved] of [
            ["clear", tail("Chance")],
            ["rain", tail("Cloud", "Chance")],
        ] as const) {
            const result = await send(message);
            expect(JSON.stringify(result.formated.slice(0, 3))).toBe(bytes);
            expect(result.formated.slice(3)).toMatchObject([
                { role: "assistant", content: "Hi!" },
                { role: "system", content: moved },
                { role: "user", content: message },
            ]);
            expect(result.cache).toStrictEqual({ mode: "snapshot", card: 21, retained: 7, tail: moved.length + 3 });
            expect(result.section).toBe(21 + moved.length + 3);
        }
        const rebuilt = await send("fog", 1001);
        expect(rebuilt.cache?.reason).toBe("expired");
        expect(JSON.stringify(rebuilt.formated)).toBe(JSON.stringify(first.formated));
    });

    it("preserves slot order across unrelated edits and reorders by activation on expiry", async () => {
        // Equal insertion orders make the activation order sensitive to the script's list order.
        const other = entry("Haze");
        const entries = [mist, other, entry("Idle", { key: "absent" })];
        const { send } = conversation(entries);
        expect((await send("fog")).texts).toEqual(["Haze\n\nMist", "Hi!", "fog"]);
        entries.splice(0, entries.length, entry("New", { key: "absent" }), other, mist);
        const reused = await send("fog");
        expect(reused.texts).toEqual(["Haze\n\nMist", "Hi!", "fog"]);
        expect(reused.cache).not.toHaveProperty("reason");
        const rebuilt = await send("fog", 1001);
        expect(rebuilt.cache?.reason).toBe("expired");
        expect(rebuilt.texts).toEqual(["Mist\n\nHaze", "Hi!", "fog"]);
    });

    it("drops retained slots over budget and reserves the wrapped tail before trimming history", async () => {
        const wrapped = tail("Cloud");
        // Response and safety reserve, greeting, wrapped lore, user. One fewer token loses only the greeting.
        const exact = 10 + 50 + 6 + wrapped.length + 3 + 7;
        const { send, host } = conversation([mist, cloud], { maxContext: exact }, 8);
        await send("fog");
        const full = await send("rain");
        expect(full.texts).toEqual(["Hi!", wrapped, "rain"]);
        expect(full.report.lore).toMatchObject({ budgetUsed: 5, rejectedCount: 0, active: 1 });
        expect(full.cache).toEqual({
            mode: "snapshot",
            reason: "overBudget",
            card: 0,
            retained: 0,
            tail: wrapped.length + 3,
        });
        expect(full.section).toBe(wrapped.length + 3);
        expect(full.report.trim?.headroom).toBe(0);
        host.db.maxContext = exact - 1;
        const trimmed = await send("rain");
        expect(trimmed.texts).toEqual([wrapped, "rain"]);
        expect(trimmed.cache).not.toHaveProperty("reason");
    });

    it("parses a slot whose entry is off only while the card can be kept", async () => {
        const { host, send } = conversation([mist, cloud], {}, 8);
        const parse = vi.spyOn(host, "parse");
        const slotParses = () => parse.mock.calls.filter(([text]) => text === "Mist").length;
        await send("fog");
        parse.mockClear();
        expect((await send("clear")).cache).not.toHaveProperty("reason");
        expect(slotParses()).toBe(1);
        parse.mockClear();
        // Cloud and the kept Mist do not fit in 8 tokens, so the card is rebuilt without Mist.
        expect((await send("rain")).cache?.reason).toBe("overBudget");
        expect(slotParses()).toBe(0);
    });

    it("lets each changing CBS slot break the card once and promotes only settled text on expiry", async () => {
        const { chat, send } = conversation(
            ["a", "b", "c"].map((key, insertorder) =>
                entry("{{getvar::" + key + "}}", { alwaysActive: true, insertorder }),
            ),
        );
        const turn = async (a: string, b: string, c: string, elapsed = 1) => {
            chat.scriptstate = { $a: a, $b: b, $c: c };
            const { cache, texts } = await send("go", elapsed);
            return [cache?.reason, texts];
        };
        expect(await turn("A", "B", "C")).toEqual(["initial", ["A\n\nB\n\nC", "Hi!", "go"]]);
        expect(await turn("A1", "B", "C")).toEqual(["entryChanged", ["B\n\nC", "Hi!", tail("A1"), "go"]]);
        expect(await turn("A1", "B1", "C")).toEqual(["entryChanged", ["C", "Hi!", tail("A1", "B1"), "go"]]);
        expect(await turn("A1", "B1", "C1")).toEqual(["entryChanged", ["Hi!", tail("A1", "B1", "C1"), "go"]]);
        expect(await turn("A1", "B1", "C2")).toEqual([undefined, ["Hi!", tail("A1", "B1", "C2"), "go"]]);
        expect(await turn("A1", "B1", "C3", 1001)).toEqual(["expired", ["A1\n\nB1", "Hi!", tail("C3"), "go"]]);
    });

    it("compares the injected active text and rebuilds once when its host becomes inactive", async () => {
        const { send } = conversation([entry("Door", { comment: "gate" }), entry("@@inject_lore gate\nopens")]);
        expect((await send("fog")).texts).toEqual(["Door opens", "Hi!", "fog"]);
        const steady = await send("fog");
        expect(steady.cache).not.toHaveProperty("reason");
        expect(steady.texts).toEqual(["Door opens", "Hi!", "fog"]);
        const stopped = await send("clear");
        expect(stopped.cache?.reason).toBe("entryChanged");
        expect(stopped.texts).toEqual(["Hi!", "clear"]);
        expect((await send("clear")).cache).not.toHaveProperty("reason");
    });

    it("drops retained entries after edits, deletion, chat overrides or module removal", async () => {
        for (const change of ["edit", "delete", "override", "module"] as const) {
            const entries = change === "module" ? [] : [mist];
            const { chat, modules, send } = conversation(entries);
            if (change === "module") modules.push(mist);
            await send("fog");
            expect((await send("clear")).texts, change).toEqual(["Mist", "Hi!", "clear"]);
            switch (change) {
                case "edit":
                    entries[0] = { ...mist, comment: "Edited" };
                    break;
                case "delete":
                    entries.pop();
                    break;
                case "override":
                    chat.loreOverrides = [{ entry: mist, off: true }];
                    break;
                case "module":
                    modules.pop();
                    break;
            }
            const result = await send("clear");
            expect(result.cache?.reason, change).toBe("entryChanged");
            expect(result.texts, change).toEqual(["Hi!", "clear"]);
        }
    });

    it("never keeps an @@activate_only_after entry in the card once deleted messages turn it off", async () => {
        const gated = entry("@@activate_only_after 3\nGated", { alwaysActive: true, insertorder: 200 });
        const { chat, send } = conversation([mist, gated]);
        expect((await send("fog")).texts).toEqual(["Mist", "Hi!", "fog"]);
        const earlier = [
            { chatId: "a", data: "hello", role: "user" as const },
            { chatId: "b", data: "Hello", role: "char" as const },
        ];
        chat.message.unshift(...earlier);
        const long = ["Mist", "Hi!", "hello", "Hello", tail("Gated"), "fog"];
        expect((await send("fog")).texts).toEqual(long);
        // The tail carried the gated entry, yet the rebuild on expiry still leaves it out of the card.
        const rebuilt = await send("fog", 1001);
        expect(rebuilt.cache?.reason).toBe("expired");
        expect(rebuilt.texts).toEqual(long);
        chat.message.splice(0, earlier.length);
        const short = await send("fog");
        expect(short.cache).not.toHaveProperty("reason");
        expect(short.texts).toEqual(["Mist", "Hi!", "fog"]);
    });

    it("rechecks retained CBS text after persona, toggle and variable changes", async () => {
        for (const change of ["persona", "toggle", "variable"] as const) {
            const { send, chat, persona } = conversation([
                entry("{{user}} {{getglobalvar::toggle_sky}} {{getvar::wind}}"),
            ]);
            chat.GLGlobalVariables = { toggle_sky: "grey" };
            chat.scriptstate = { $wind: "north" };
            await send("fog");
            expect((await send("clear")).texts, change).toEqual(["Ari grey north", "Hi!", "clear"]);
            if (change === "persona") persona.name = "Nia";
            if (change === "toggle") chat.GLGlobalVariables.toggle_sky = "blue";
            if (change === "variable") chat.scriptstate.$wind = "west";
            const result = await send("clear");
            expect(result.cache?.reason, change).toBe("entryChanged");
            expect(result.texts, change).toEqual(["Hi!", "clear"]);
        }
    });

    it("corrects the lore section in both directions when the formatted prefix changes", async () => {
        const prefix: PromptItem = { type: "plain", role: "bot", type2: "normal", text: "{{getvar::season}}" };
        const { chat, send } = conversation([mist, cloud, entry("@@exclude_keys snow\nWind", { key: "rain" })], {
            template: [prefix, ...template],
        });
        chat.scriptstate = { $season: "Fall" };
        await send("fog");
        const retained = await send("clear");
        expect(retained.section).toBe(7);
        chat.scriptstate.$season = "Winter";
        const dropped = await send("rain");
        expect(dropped.texts).toEqual(["Winter", "Hi!", tail("Cloud", "Wind"), "rain"]);
        const wrapped = tail("Cloud", "Wind").length + 3;
        expect(dropped.cache).toEqual({
            mode: "snapshot",
            reason: "prefixChanged",
            card: 0,
            retained: 0,
            tail: wrapped,
        });
        expect(dropped.section).toBe(wrapped);
        expect(dropped.report.adjustment).toBe(0);

        // Removing Cloud and its two separators from the tail saves seven tokens. Its own message costs eight.
        chat.scriptstate.$season = "Spring";
        const promoted = await send("rain");
        expect(promoted.texts).toEqual(["Spring", "Cloud", "Hi!", tail("Wind"), "rain"]);
        expect(promoted.cache).toEqual({
            mode: "snapshot",
            reason: "prefixChanged",
            card: 8,
            retained: 0,
            tail: tail("Wind").length + 3,
        });
        expect(promoted.section).toBe(wrapped + 1);
        expect(promoted.report.adjustment).toBe(0);
    });

    it("preserves a preceding lore card when memory rebuilds and rebuilds a trailing lore card when long-term memory changes", async () => {
        const makeMemory = (entries: loreBook[], templateOrder: PromptItem[]) => {
            const { send, host } = conversation(entries, {
                template: templateOrder,
                maxContext: 4000,
                hypaV3: true,
                db: { memoryAlgorithmType: "structuredMemory" },
            });
            const memory = host.memoryJob.structuredMemory;
            const page = memoryRecords(["map"], "Harbor map").pages[0];
            page.sections[0].heading = "overview";
            page.sections[0].body = "The quay faces east.";
            let pages = [{ ...page, contextMode: "always" as const }];
            host.memoryJob.structuredMemory = {
                ...memory,
                placement: { now: 1000, policy: { estimatedCacheTtlMs: 0 } },
                records: () => ({ ...memory.records(), pages }),
            };
            return {
                host,
                send,
                setPages(next: typeof pages) {
                    pages = next;
                },
            };
        };

        // lorebook -> memory: rebuilding memory behind lorebook keeps Mist in the preceding card.
        const loreFirst = makeMemory(
            [mist, entry("@@probability 100\nWind", { alwaysActive: true })],
            [card, { type: "memory" }, beforeLast, dynamic, last],
        );
        const loreFirstT1 = await loreFirst.send("fog");
        expect(loreFirstT1.cache?.reason).toBe("initial");
        const loreFirstT2 = await loreFirst.send("rain");
        expect(loreFirstT2.texts.join(" ")).toContain("Harbor map");
        expect(loreFirstT2.texts[0]).toBe("Mist");
        expect(loreFirstT2.cache).not.toHaveProperty("reason");
        expect(loreFirstT2.cache?.retained).toBe(7);

        // memory -> lorebook: adding long-term memory in front of lorebook rebuilds the trailing card.
        const memoryFirst = makeMemory(
            [mist, entry("@@probability 100\nWind", { alwaysActive: true })],
            [{ type: "memory" }, card, beforeLast, dynamic, last],
        );
        memoryFirst.setPages([]);
        const memoryFirstT1 = await memoryFirst.send("fog");
        expect(memoryFirstT1.cache?.reason).toBe("initial");
        const page = memoryRecords(["map"], "Harbor map").pages[0];
        page.sections[0].heading = "overview";
        page.sections[0].body = "The quay faces east.";
        memoryFirst.setPages([{ ...page, contextMode: "always" }]);
        const memoryFirstT2 = await memoryFirst.send("rain");
        expect(memoryFirstT2.texts.join(" ")).toContain("Harbor map");
        expect(memoryFirstT2.section).toBe(memoryFirstT1.section - 7);
        expect(memoryFirstT2.texts).not.toContain("Mist");
        expect(memoryFirstT2.texts.slice(-3)).toEqual([tail("Wind"), expect.any(String), "rain"]);
        const tokens = await countPromptTokens(memoryFirst.host.tokenizer, memoryFirstT2.formated.slice(-3, -2));
        expect(memoryFirstT2.cache).toEqual({
            mode: "snapshot",
            reason: "prefixChanged",
            card: 0,
            retained: 0,
            tail: tokens,
        });
        expect(memoryFirstT2.section).toBe(tokens);
        expect(memoryFirstT2.report.adjustment).toBe(0);
    });

    it("ignores a warm snapshot in Off, split and the utility bot template", async () => {
        const { host, send } = conversation([mist, cloud]);
        expect((await send("fog")).texts).toEqual(["Mist", "Hi!", "fog"]);
        delete host.db.promptSettings.loreCacheMode;
        const off = await send("rain");
        expect(off.texts).toEqual(["Cloud", "Hi!", "rain"]);
        expect(off.report.lore).not.toHaveProperty("cache");
        expect(off.lorePlacement).toBeUndefined();

        host.db.promptSettings.loreCacheMode = "split";
        const split = await send("rain");
        expect(split.formated).toStrictEqual([
            off.formated[1],
            { role: "system", content: tail("Cloud") },
            off.formated[2],
        ]);
        expect(split.cache).toEqual({ mode: "split", card: 0, retained: 0, tail: tail("Cloud").length + 3 });
        expect(split.lorePlacement).toBeUndefined();

        host.db.promptSettings.loreCacheMode = "snapshot";
        host.speaker.utilityBot = true;
        const utility = await send("rain");
        expect(utility.formated).toStrictEqual(off.formated);
        expect(utility.report.lore).not.toHaveProperty("cache");
        expect(utility.lorePlacement).toBeUndefined();
    });

    it("sends only active lore without a snapshot or report when the template has no dynamic card", async () => {
        const { send, host } = conversation([mist, cloud], {
            template: [card, CHAT_CARD],
            promptSettings: { loreCacheMode: "snapshot", ignoreDynamicSlotPreference: true },
        });
        const result = await send("rain");
        expect(result.texts).toEqual(["Cloud", "Hi!", "rain"]);
        expect(result.report.lore).not.toHaveProperty("cache");
        expect(result.lorePlacement).toBeUndefined();
        expect(result.section).toBe(8);
        delete host.db.promptSettings.loreCacheMode;
        const off = await send("rain");
        expect(result.formated).toStrictEqual(off.formated);
        expect(result.report).toStrictEqual(off.report);
    });

    it("keeps the card between sends without a user turn when a dynamic card takes the tail", async () => {
        const { send, chat } = conversation([mist, cloud], {
            template: [card, CHAT_CARD, { type: "dynamic" }],
        });
        chat.message[0].role = "char";
        const first = await send("fog");
        expect(first.texts).toEqual(["Mist", "Hi!", "fog"]);
        expect(first.cache).toMatchObject({ mode: "snapshot", reason: "initial" });
        const second = await send("rain");
        expect(second.texts).toEqual(["Mist", "Hi!", "rain", tail("Cloud")]);
        expect(second.cache).not.toHaveProperty("reason");
    });
});
