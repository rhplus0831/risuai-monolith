// @vitest-environment node
import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { character, Chat, customscript, Database } from "../../../shared/database.ts";
import { createScriptCache, runRegexScripts, type RegexScriptMode } from "../../../shared/scripts/regex.ts";
import type { RunSetup } from "../jobs/runSetup.ts";
import { createSharedScriptCache, runScriptTail } from "../prompt/scripts.ts";
import type { ScriptWorkerPool } from "../scripts/workerPool.ts";
import { createNodeCbsEvaluator } from "./cbsHost.ts";

const script = (fields: Partial<customscript> = {}): customscript => ({
    comment: "",
    in: "old",
    out: "$&",
    type: "editprocess",
    ...fields,
});

function fixture(scripts: customscript[]) {
    const chat = {
        id: "chat",
        message: [
            { role: "user", data: "previous one" },
            { role: "user", data: "current" },
        ],
        scriptstate: { $x: "one", $needle: "cat" },
    } satisfies Partial<Chat>;
    const char = {
        type: "character",
        chaId: "c",
        name: "Risu",
        firstMessage: "previous greeting",
        chats: [chat],
        chatPage: 0,
        customscript: scripts,
    } as unknown as character;
    const db = { characters: [char], personas: [] } as unknown as Database;
    const evaluator = createNodeCbsEvaluator(db, { selectedCharID: 0 });
    const parse = vi.spyOn(evaluator, "risuChatParser");
    const check = vi.fn();
    const setup = {
        scope: { characterId: "c", chatId: chat.id, db },
        bindings: { evaluator, services: { fence() {}, liveChat: () => chat } },
        nativeCtx: {
            signal: new AbortController().signal,
            identity: { characterId: "c", chatId: chat.id, presetId: null, personaId: null },
        },
        check,
    } as unknown as RunSetup;
    const runScripts = vi.fn<ScriptWorkerPool["runScripts"]>(async ({ data, scripts, mode, chatID }, { host }) =>
        runRegexScripts(data, scripts, {
            mode,
            chatID,
            parse: host.parse,
            repeatBackSource: host.repeatBack,
            applyEffect: host.effect,
        }),
    );
    const scriptWorkers = { runScripts } as unknown as ScriptWorkerPool;
    const sharedCache = createSharedScriptCache();
    const effect = vi.fn();
    return {
        chat,
        runScripts,
        parse,
        check,
        sharedCache,
        effect,
        send: (text: string, mode: RegexScriptMode = "editprocess", chatID = 0, cache = createScriptCache()) =>
            runScriptTail(
                { setup, scriptWorkers, cache, sharedCache, assetMatches: new Map() },
                char,
                text,
                mode,
                chatID,
                {},
                effect,
            ),
    };
}

describe("shared editprocess results", () => {
    it("skips malformed stored rows before keying or executing the remaining scripts", async () => {
        const unnamed = { type: "editprocess", in: "old", out: "new" };
        const f = fixture([null, { ...unnamed, ableFlag: true, flag: 1 }, unnamed] as unknown as customscript[]);
        expect(await f.send("old")).toBe("new");
        expect(f.runScripts.mock.calls[0][0].scripts).toEqual([unnamed]);
    });

    it("stores a changed plain-text parse result and reuses it in a later job", async () => {
        const f = fixture([script({ out: "rewritten" })]);

        expect(await f.send("old")).toBe("rewritten");
        expect(f.parse.mock.calls.map(([text]) => text)).toContain("rewritten");
        expect(f.effect).not.toHaveBeenCalled();
        // send creates a fresh job-local cache each time; only the shared cache survives.
        expect(await f.send("old")).toBe("rewritten");
        expect(f.runScripts).toHaveBeenCalledTimes(1);
        expect(f.sharedCache.stats()).toMatchObject({ entries: 1, hits: 1, misses: 1 });
    });

    it.each(["rewritten", ""])("reuses the worker's callback-free result %j across jobs", async (data) => {
        const f = fixture([script({ out: data })]);
        f.runScripts.mockResolvedValueOnce({ data });
        const secondJobCache = createScriptCache();
        const setJobResult = vi.spyOn(secondJobCache, "set");

        expect(await f.send("old")).toBe(data);
        expect(await f.send("old", "editprocess", 0, secondJobCache)).toBe(data);
        expect(f.runScripts).toHaveBeenCalledTimes(1);
        expect(f.sharedCache.stats()).toEqual({ entries: 1, bytes: Buffer.byteLength(data) + 128, hits: 1, misses: 1 });
        expect(setJobResult).toHaveBeenCalledTimes(data === "" ? 0 : 1);
    });

    it("checks the job cache before looking up a shared result", async () => {
        const f = fixture([script({ out: "{{getvar::x}}" })]);
        const jobCache = createScriptCache();

        expect(await f.send("old", "editprocess", 0, jobCache)).toBe("one");
        f.chat.scriptstate.$x = "two";
        expect(await f.send("old", "editprocess", 0, jobCache)).toBe("one");
        expect(f.runScripts).toHaveBeenCalledTimes(1);
        expect(f.sharedCache.stats()).toEqual({ entries: 0, bytes: 0, hits: 0, misses: 1 });
    });

    it("reads the current variable when a replacement calls CBS", async () => {
        const f = fixture([script({ out: "{{getvar::x}}" })]);

        expect(await f.send("old")).toBe("one");
        f.chat.scriptstate.$x = "two";
        expect(await f.send("old")).toBe("two");
        expect(f.runScripts).toHaveBeenCalledTimes(2);
        expect(f.sharedCache.stats().entries).toBe(0);
    });

    it("reads the current previous message when a script uses @@repeat_back", async () => {
        const f = fixture([script({ in: "previous \\w+", out: "@@repeat_back end_nl" })]);

        expect(await f.send("current", "editprocess", 1)).toBe("current\nprevious one");
        f.chat.message[0].data = "previous two";
        expect(await f.send("current", "editprocess", 1)).toBe("current\nprevious two");
        expect(f.runScripts).toHaveBeenCalledTimes(2);
        expect(f.sharedCache.stats().entries).toBe(0);
    });

    it.each([
        ["@@emo happy", "old", { kind: "emotion", name: "happy" }],
        ["@@inject", "", { kind: "inject", text: "old" }],
    ])("runs the %s effect on each send", async (out, expected, effect) => {
        const f = fixture([script({ out })]);

        expect(await f.send("old")).toBe(expected);
        expect(await f.send("old")).toBe(expected);
        expect(f.effect.mock.calls).toEqual([[effect], [effect]]);
        expect(f.runScripts).toHaveBeenCalledTimes(2);
        expect(f.sharedCache.stats().entries).toBe(0);
    });

    it("changes the shared key with the expanded CBS pattern and recomputes the result", async () => {
        const needle = "{{getvar::needle}}";
        const f = fixture([script({ in: needle, out: "matched", flag: "g<order 10, cbs>", ableFlag: true })]);
        const lookup = vi.spyOn(f.sharedCache, "get");

        expect(await f.send("cat or dog")).toBe("matched or dog");
        f.chat.scriptstate.$needle = "dog";
        expect(await f.send("cat or dog")).toBe("cat or matched");
        f.chat.scriptstate.$needle = "cat";
        expect(await f.send("cat or dog")).toBe("matched or dog");

        const [cat, dog, catAgain] = lookup.mock.calls.map(([key]) => key);
        expect(cat).toMatch(/^[0-9a-f]{64}$/);
        expect(dog).toMatch(/^[0-9a-f]{64}$/);
        expect(dog).not.toBe(cat);
        expect(catAgain).toBe(cat);
        // Each send expands once for both keys and once in the worker.
        expect(f.parse.mock.calls.filter(([text]) => text === needle)).toHaveLength(6);
        expect(f.sharedCache.stats()).toEqual({ entries: 0, bytes: 0, hits: 0, misses: 3 });
    });

    it("reuses a callback-free worker result only for the same expanded pattern", async () => {
        const needle = "{{getvar::needle}}";
        const f = fixture([script({ in: needle, out: "matched", flag: "g<cbs>", ableFlag: true })]);
        f.runScripts
            .mockResolvedValueOnce({ data: "matched or dog" })
            .mockResolvedValueOnce({ data: "cat or matched" });

        expect(await f.send("cat or dog")).toBe("matched or dog");
        f.chat.scriptstate.$needle = "dog";
        expect(await f.send("cat or dog")).toBe("cat or matched");
        f.chat.scriptstate.$needle = "cat";
        expect(await f.send("cat or dog")).toBe("matched or dog");

        expect(f.runScripts).toHaveBeenCalledTimes(2);
        expect(f.parse.mock.calls.filter(([text]) => text === needle)).toHaveLength(3);
        expect(f.sharedCache.stats()).toMatchObject({ entries: 2, hits: 1, misses: 2 });
    });

    it("distinguishes a skipped empty pattern from a nonempty pattern that expands to empty", async () => {
        const regex = script({ in: "", out: "new", flag: "u<cbs>", ableFlag: true });
        const f = fixture([regex]);
        f.chat.scriptstate.$needle = "";

        expect(await f.send("old")).toBe("old");
        expect(f.sharedCache.stats().entries).toBe(1);
        regex.in = "{{getvar::needle}}";
        expect(await f.send("old")).toBe("newold");
        expect(f.runScripts).toHaveBeenCalledTimes(2);
        expect(f.sharedCache.stats()).toEqual({ entries: 1, bytes: 131, hits: 0, misses: 2 });
    });

    it.each(["editinput", "editoutput", "editdisplay"] as const)("leaves %s out of the shared cache", async (mode) => {
        const f = fixture([script({ type: mode })]);
        const lookup = vi.spyOn(f.sharedCache, "get");
        const store = vi.spyOn(f.sharedCache, "set");

        expect(await f.send("old", mode)).toBe("old");
        expect(await f.send("old", mode)).toBe("old");
        expect(f.runScripts).toHaveBeenCalledTimes(2);
        expect(lookup).not.toHaveBeenCalled();
        expect(store).not.toHaveBeenCalled();
    });

    it("skips shared caching when there are no scripts for editprocess", async () => {
        const f = fixture([script({ type: "editinput" })]);

        expect(await f.send("old")).toBe("old");
        expect(f.runScripts).not.toHaveBeenCalled();
        expect(f.sharedCache.stats()).toEqual({ entries: 0, bytes: 0, hits: 0, misses: 0 });
    });

    it("isolates text without a chat index from indexed messages", async () => {
        const f = fixture([script({ in: "previous", out: "@@repeat_back end_nl" })]);

        expect(await f.send("current", "editprocess", -1)).toBe("current");
        expect(await f.send("current", "editprocess", 0)).toBe("current\nprevious");
        expect(await f.send("current", "editprocess", -1)).toBe("current");
        expect(f.runScripts).toHaveBeenCalledTimes(2);
        expect(f.sharedCache.stats()).toEqual({ entries: 1, bytes: 135, hits: 1, misses: 2 });
    });

    it("keeps results out of the cache after a worker error or failed job check", async () => {
        const f = fixture([script()]);
        f.runScripts.mockResolvedValueOnce({ error: "worker failed" });
        await expect(f.send("old")).rejects.toThrow("worker failed");
        f.check.mockImplementationOnce(() => {
            throw new Error("job ended");
        });
        await expect(f.send("old")).rejects.toThrow("job ended");
        expect(f.sharedCache.stats().entries).toBe(0);

        expect(await f.send("old")).toBe("old");
        expect(f.runScripts).toHaveBeenCalledTimes(3);
        expect(f.sharedCache.stats().entries).toBe(1);
    });
});

describe("the shared script cache's byte limits", () => {
    const key = (name: string) => createHash("sha256").update(name).digest("hex");

    it("evicts by access order, accounts for replacements and skips oversized entries", () => {
        const cache = createSharedScriptCache({ maxBytes: 264, maxEntryBytes: 133 });
        const first = key("first");
        const second = key("second");
        const third = key("third");
        cache.set(first, "é");
        cache.set(second, "😀");
        expect(cache.stats()).toEqual({ entries: 2, bytes: 262, hits: 0, misses: 0 });

        expect(cache.get(first)).toBe("é");
        cache.set(third, "a");
        expect(cache.get(second)).toBeUndefined();
        cache.set(first, "éé");
        expect(cache.stats()).toEqual({ entries: 2, bytes: 261, hits: 1, misses: 1 });

        cache.set(first, "😀ab");
        cache.set(second, "😀ab");
        expect(cache.get(first)).toBe("éé");
        expect(cache.get(second)).toBeUndefined();
        cache.set(third, "");
        expect(cache.get(third)).toBe("");
        expect(cache.stats()).toEqual({ entries: 2, bytes: 260, hits: 3, misses: 2 });

        cache.clear();
        expect(cache.stats()).toEqual({ entries: 0, bytes: 0, hits: 0, misses: 0 });
        expect(cache.get(first)).toBeUndefined();
    });

    it("skips an entry larger than the whole cache", () => {
        const cache = createSharedScriptCache({ maxBytes: 129, maxEntryBytes: 200 });
        cache.set(key("too large"), "é");
        expect(cache.stats().entries).toBe(0);
        cache.set(key("fits"), "a");
        expect(cache.stats()).toEqual({ entries: 1, bytes: 129, hits: 0, misses: 0 });
    });
});
