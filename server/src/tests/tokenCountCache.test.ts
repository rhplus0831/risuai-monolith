// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { LLMTokenizer } from "../../../shared/llm.ts";
import { createTokenCountCache, type TokenCountCache, tokenCountCacheKey } from "../data/tokenCountCache.ts";
import { tokenizerCountIdentity } from "../prompt/tokenizers/countVersions.ts";
import type { Tokenizers } from "../prompt/tokenizers/index.ts";
import { createTokenCounter, tokenCountKey } from "../prompt/tokens.ts";
import { scope } from "./tokenFixtures.ts";

// The persistent token count cache (`server/src/data/tokenCountCache.ts`) and the counter's use of it
// (`server/src/prompt/tokens.ts` `count`). The file: rows kept across a reopen, no text stored, a key
// stored once, the row bound reached by evicting the rows used longest ago (also at startup), a hit
// touching `used_at` only after an hour, a file that cannot be opened serving and storing nothing, a
// closed cache serving nothing. The counter: a local family's count stored whatever
// `useTokenizerCaching` says and served without the tokenizers, shared by two models of one family,
// separated by family; Google counts, refusals, aborted counts and `countLocal` never stored.

const dirs: string[] = [];
const caches: TokenCountCache[] = [];
function tempFile(): string {
    const dir = mkdtempSync(path.join(os.tmpdir(), "risu-token-count-cache-"));
    dirs.push(dir);
    return path.join(dir, "tokenCounts.sqlite");
}
function open(options: Omit<Parameters<typeof createTokenCountCache>[0], "file"> & { file?: string } = {}) {
    const cache = createTokenCountCache({ file: options.file ?? tempFile(), ...options });
    caches.push(cache);
    return cache;
}

function storedRows(file: string) {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
        return db.prepare("SELECT COUNT(*) AS rows FROM counts").get()!.rows;
    } finally {
        db.close();
    }
}

beforeAll(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
    for (const cache of caches.splice(0)) {
        cache.close();
    }
    for (const dir of dirs.splice(0)) {
        rmSync(dir, { recursive: true, force: true });
    }
});

describe("createTokenCountCache", () => {
    it("keeps rows across a reopen and stores only hashes of the keys", () => {
        const file = tempFile();
        const first = open({ file });
        expect(first.get("a secret text")).toBeNull();
        first.set("a secret text", 42);
        first.set("other", 0);
        expect(first.get("a secret text")).toBe(42);
        expect(first.get("other")).toBe(0);
        first.close();
        expect(first.get("a secret text")).toBeNull();

        const second = open({ file });
        expect(second.get("a secret text")).toBe(42);
        expect(storedRows(file)).toBe(2);
        second.close();
        const bytes = readFileSync(file);
        expect(bytes.includes(Buffer.from("a secret text", "utf16le"))).toBe(false);
        expect(bytes.includes(Buffer.from("a secret text", "utf8"))).toBe(false);
    });

    it("keeps the first count of a key and refuses a count that is not a whole number", () => {
        const file = tempFile();
        const cache = open({ file });
        cache.set("k", 3);
        cache.set("k", 9);
        expect(cache.get("k")).toBe(3);
        cache.set("bad", -1);
        cache.set("bad", 1.5);
        cache.set("bad", Number.NaN);
        expect(cache.get("bad")).toBeNull();
        expect(storedRows(file)).toBe(1);
    });

    it("keys by the UTF-16 string, so two lone surrogates never share a row", () => {
        expect(tokenCountCacheKey("\ud800").equals(tokenCountCacheKey("\ud801"))).toBe(false);
        const cache = open();
        cache.set("\ud800", 1);
        expect(cache.get("\ud801")).toBeNull();
    });

    it("evicts the rows used longest ago toward 90% of the bound, touching a hit only after an hour", () => {
        let clock = 1_000_000;
        const file = tempFile();
        const cache = open({ file, maxRows: 10, trimRowsPerSet: 256, now: () => clock });
        for (let i = 0; i < 10; i++) {
            cache.set(`k${i}`, i);
            clock += 1000;
        }
        // A hit within the hour leaves k0 the oldest; a hit after it makes k1 the newest.
        expect(cache.get("k0")).toBe(0);
        clock += 60 * 60 * 1000 + 1;
        expect(cache.get("k1")).toBe(1);
        cache.set("k10", 10);
        expect(storedRows(file)).toBe(9);
        expect(cache.get("k0")).toBeNull();
        expect(cache.get("k2")).toBeNull();
        expect(cache.get("k1")).toBe(1);
        expect(cache.get("k10")).toBe(10);
    });

    it.each([5, 9, 13, 17, 21])("keeps the startup trim within its row budget when deletion %i fails", (failAt) => {
        const file = tempFile();
        // Even after five four-row commits, reopening still needs to trim to nine.
        const initialRows = 31;
        let clock = 0;
        const first = open({ file, now: () => clock++ });
        for (let i = 0; i < initialRows; i++) {
            first.set(`k${i}`, i);
        }
        first.close();
        const options = { file, maxRows: 10, trimRowsPerSet: 4 };
        // The stored counts are zero-based in eviction order. Interrupt a different batch on each fresh file.
        const db = new DatabaseSync(file);
        try {
            db.exec(`CREATE TRIGGER interrupt_trim BEFORE DELETE ON counts WHEN OLD.count = ${failAt - 1}
                BEGIN SELECT RAISE(ABORT, 'interrupted trim'); END`);
            open(options).close();
            // At most three earlier deletions can share a four-row transaction with the refused one.
            const committed = initialRows - Number(storedRows(file));
            expect(committed).toBeGreaterThanOrEqual(failAt - options.trimRowsPerSet);
            expect(committed).toBeLessThan(failAt);
            db.exec("DROP TRIGGER interrupt_trim");
        } finally {
            db.close();
        }
        const second = open(options);
        expect(storedRows(file)).toBe(9);
        expect(second.get("k21")).toBeNull();
        expect(second.get("k22")).toBe(22);
        expect(second.get("k30")).toBe(30);
    });

    it("serves and stores nothing when the file cannot be opened, without throwing", () => {
        const file = tempFile();
        const original = "not a database, ".repeat(512);
        writeFileSync(file, original);
        const cache = open({ file });
        cache.set("k", 1);
        expect(cache.get("k")).toBeNull();
        expect(readFileSync(file, "utf8")).toBe(original);
    });

    it("answers a miss when a read fails", () => {
        const file = tempFile();
        const cache = open({ file });
        cache.set("k", 1);
        const db = new DatabaseSync(file);
        db.exec("DROP TABLE counts");
        db.close();
        expect(cache.get("k")).toBeNull();
        cache.set("k", 2);
    });
});

/** A stub set that answers `count` with the text length and `encode` with that many ids. */
function stubTokenizers(options: { refuse?: string } = {}) {
    const calls: [string, string, string][] = [];
    const answer = (family: string, text: string) => {
        if (options.refuse !== undefined && text.includes(options.refuse)) {
            throw new Error(`The text contains a special token that is not allowed: ${options.refuse}`);
        }
        return text.length + family.length;
    };
    const tokenizers = {
        count: vi.fn(async (family: string, text: string) => {
            calls.push(["count", family, text]);
            return answer(family, text);
        }),
        encode: vi.fn(async (family: string, text: string) => {
            calls.push(["encode", family, text]);
            return new Uint32Array(answer(family, text));
        }),
        dispose: async () => {},
    } satisfies Tokenizers;
    return { tokenizers, calls };
}

describe("the counter with a persistent cache", () => {
    it("stores a local count with caching off and serves it again without the tokenizers, also after a restart", async () => {
        const file = tempFile();
        const { tokenizers, calls } = stubTokenizers();
        const counter = createTokenCounter({ tokenizers, countCache: open({ file }) });
        const off = scope({ useTokenizerCaching: false });
        expect(await counter.count("hello", off)).toBe(15);
        expect(await counter.count("hello", off)).toBe(15);
        // Only the count crosses from the set, not the ids.
        expect(calls).toEqual([["count", "o200k_base", "hello"]]);

        const restarted = createTokenCounter({ tokenizers, countCache: open({ file }) });
        expect(await restarted.count("hello", off)).toBe(15);
        expect(await restarted.count("hello", scope({ useTokenizerCaching: true }))).toBe(15);
        expect(calls).toHaveLength(1);
    });

    it("requests only the scalar on a count miss and keeps the id cache for explicit encodes", async () => {
        const { tokenizers, calls } = stubTokenizers();
        const cache = open();
        const counter = createTokenCounter({ tokenizers, countCache: cache });
        const on = scope({ useTokenizerCaching: true });
        expect(await counter.count("hello", on)).toBe(15);
        expect(await counter.count("hello", on)).toBe(15);
        expect(calls).toEqual([["count", "o200k_base", "hello"]]);
        expect((await counter.encode("hello", on)).length).toBe(15);
        expect((await counter.encode("hello", on)).length).toBe(15);
        expect(calls.slice(1)).toEqual([["encode", "o200k_base", "hello"]]);
        expect(cache.get(tokenCountKey("o200k_base", "hello"))).toBe(15);
    });

    it("keeps encodes out of the persistent scalar cache while caching subsequent counts", async () => {
        const { tokenizers } = stubTokenizers();
        const file = tempFile();
        const cache = open({ file });
        const counter = createTokenCounter({ tokenizers, countCache: cache });
        await counter.encode("bias", scope({ useTokenizerCaching: true }));
        expect(storedRows(file)).toBe(0);
        expect(await counter.count("bias", scope())).toBe(14);
        expect(storedRows(file)).toBe(1);
    });

    it("shares counts between models of one family and separates families", async () => {
        const { tokenizers, calls } = stubTokenizers();
        const counter = createTokenCounter({ tokenizers, countCache: open() });
        await counter.count("text", scope({ aiModel: "gpt-5.5" }));
        await counter.count("text", scope({ aiModel: "gpt-5.4-mini" }));
        await counter.count("text", scope({ model: { tokenizer: LLMTokenizer.Claude } }));
        expect(calls).toEqual([
            ["count", "o200k_base", "text"],
            ["count", "claude", "text"],
        ]);
    });

    it("keys by the family's count identity, so a version bump or another Unicode table misses", () => {
        expect(tokenCountKey("claude", "t")).toBe(JSON.stringify([tokenizerCountIdentity("claude"), "t"]));
        expect(tokenizerCountIdentity("claude")).toBe("claude:1:");
        expect(tokenizerCountIdentity("o200k_base")).toBe(`o200k_base:1:${process.versions.unicode}`);
    });

    it("never stores a Google count, a refusal, an aborted count, or a countLocal", async () => {
        const { tokenizers } = stubTokenizers({ refuse: "<|endoftext|>" });
        const file = tempFile();
        const cache = open({ file });
        const set = vi.spyOn(cache, "set");
        const fetchImpl = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ totalTokens: 7 })));
        const counter = createTokenCounter({ tokenizers, fetchImpl, countCache: cache });
        const google = scope({
            model: { tokenizer: LLMTokenizer.GoogleCloud, internalID: "gemini-3-flash-preview" },
            googleClaudeTokenizing: true,
            googleAccessToken: "test-google-key",
        });
        expect(await counter.count("reply", google)).toBe(7);
        await expect(counter.count("a <|endoftext|>", scope())).rejects.toThrow("special token");
        const controller = new AbortController();
        const pending = counter.count("late", scope(), controller.signal);
        controller.abort(new Error("stopped"));
        await expect(pending).rejects.toThrow("stopped");
        expect(await counter.countLocal("local", scope())).toBe(15);
        expect(set).not.toHaveBeenCalled();
        expect(storedRows(file)).toBe(0);
    });

    it("rejects an aborted signal on entry even when the count is stored", async () => {
        const { tokenizers } = stubTokenizers();
        const cache = open();
        const counter = createTokenCounter({ tokenizers, countCache: cache });
        await counter.count("stored", scope());
        await expect(counter.count("stored", scope(), AbortSignal.abort(new Error("gone")))).rejects.toThrow("gone");
    });
});
