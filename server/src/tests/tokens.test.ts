// @vitest-environment node
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import path from "node:path";
import { Tiktoken } from "@dqbd/tiktoken";
import { afterAll, afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { tokenCountCacheKey } from "../data/tokenCountCache.ts";
import {
    createWorkerTokenizers,
    LONG_TEXT_UNITS,
    type TokenizerWorkerPort,
    type WorkerTokenizers,
} from "../prompt/tokenizers/workerHost.ts";
import type { TokenizerWorkerCall } from "../prompt/tokenizers/worker.ts";
import {
    createTokenizers,
    TOKENIZER_FAMILIES,
    type TokenizerFamily,
    type Tokenizers,
} from "../prompt/tokenizers/index.ts";
import * as tokenizerWorkers from "../prompt/tokenizers/workerHost.ts";
import { createResourceTestClient } from "./testSupport.ts";
import { SMOKE_TEXTS } from "../prompt/tokenizers/loadAll.ts";
import { readTokenizerPayload, resolveTokenizerPayload } from "../prompt/tokenizers/payloads.ts";
import {
    createTokenCounter,
    GOOGLE_COUNT_TIMEOUT_MS,
    TOKEN_CACHE_SIZE,
    TOKEN_COUNT_LRU_SIZE,
    TOKEN_ID_CACHE_MAX_BYTES,
    TOKEN_ID_CACHE_MAX_ENTRY_BYTES,
    tokenCountKey,
    type TokenCountScope,
} from "../prompt/tokens.ts";
import { LLMTokenizer } from "../../../shared/llm.ts";
import { ChatTokenCounter } from "../../../shared/prompt/chatTokens.ts";
import { selectTokenizer, type TokenizerChoice } from "../../../shared/tokenizerChoice.ts";
import { fixture, makeTempRoot, materialize, removeTempRoots, REPO_ROOT, scope, TEXT_NAMES } from "./tokenFixtures.ts";

/**
 * The server tokenizers' contracts that need no family's payload (or one small one): the fixture's
 * shape, dispose, payload resolution, the shared routing, the counter against a stub, and the shared
 * token arithmetic. The browser parity is `tokenParity.test.ts`; the fresh-process loads are
 * `tokenPlainNode.test.ts`.
 */
afterAll(removeTempRoots);

describe("shared cold worker calls", () => {
    function heldWorker() {
        class Port extends EventEmitter implements TokenizerWorkerPort {
            postMessage = vi.fn<(call: TokenizerWorkerCall) => void>();
            ref() {}
            unref() {}
            terminate = vi.fn(async () => {});
        }
        const port = new Port();
        const tokenizers = createWorkerTokenizers({
            rootDir: REPO_ROOT,
            startWorker: () => port,
            idleTimer: () => () => {},
        });
        onTestFinished(() => tokenizers.dispose());
        const answer = (value: number | Uint32Array) =>
            port.emit("message", { id: port.postMessage.mock.calls[0][0].id, value });
        return { port, tokenizers, answer };
    }

    it.each(["count", "encode"] as const)(
        "coalesces identical cold %s calls and gives encode waiters independent arrays",
        async (op) => {
            const { port, tokenizers, answer } = heldWorker();
            const first = tokenizers[op]("cl100k_base", "shared text");
            const second = tokenizers[op]("cl100k_base", "shared text");
            expect(port.postMessage.mock.calls).toEqual([
                [{ id: expect.any(Number), op, family: "cl100k_base", text: "shared text" }],
            ]);
            const value = op === "count" ? 3 : new Uint32Array([7, 11, 13]);
            answer(value);
            const [a, b] = await Promise.all([first, second]);
            expect(a).toEqual(value);
            expect(b).toEqual(value);
            if (a instanceof Uint32Array && b instanceof Uint32Array) {
                expect(a.buffer).not.toBe(b.buffer);
                expect(a.buffer).not.toBe((value as Uint32Array).buffer);
                a[0] = 99;
                expect([...b]).toEqual([7, 11, 13]);
            }
            expect(port.postMessage).toHaveBeenCalledTimes(1);
        },
    );

    it.each(["count", "encode"] as const)(
        "cancels only the departing %s waiter while the other receives the worker answer",
        async (op) => {
            const { port, tokenizers, answer } = heldWorker();
            const left = new AbortController();
            const right = new AbortController();
            const text = "x".repeat(LONG_TEXT_UNITS + 1);
            const first = tokenizers[op]("llama", text, left.signal);
            const second = tokenizers[op]("llama", text, right.signal);
            const reason = new Error("first caller left");
            const rejected = expect(first).rejects.toBe(reason);
            left.abort(reason);
            await rejected;
            expect(port.terminate).not.toHaveBeenCalled();
            expect(right.signal.aborted).toBe(false);
            answer(op === "count" ? 7 : new Uint32Array([7]));
            expect(await second).toEqual(op === "count" ? 7 : new Uint32Array([7]));
            expect(port.postMessage).toHaveBeenCalledTimes(1);
        },
    );

    it.each(["count", "encode"] as const)(
        "aborts the shared long %s worker only after every waiter cancels",
        async (op) => {
            const { port, tokenizers } = heldWorker();
            const left = new AbortController();
            const right = new AbortController();
            const text = "x".repeat(LONG_TEXT_UNITS + 1);
            const settled = Promise.allSettled([
                tokenizers[op]("llama", text, left.signal),
                tokenizers[op]("llama", text, right.signal),
            ]);
            const reasons = [new Error("left"), new Error("right")];
            left.abort(reasons[0]);
            expect(port.terminate).not.toHaveBeenCalled();
            right.abort(reasons[1]);
            expect(await settled).toEqual(reasons.map((reason) => ({ status: "rejected", reason })));
            expect(port.terminate).toHaveBeenCalledTimes(1);
            expect(port.postMessage).toHaveBeenCalledTimes(1);
        },
    );
});

describe("the fixture", () => {
    it("covers exactly the server's families and the smoke strings", () => {
        expect(Object.keys(fixture.families).sort()).toEqual([...TOKENIZER_FAMILIES].sort());
        expect(TEXT_NAMES).toContain("empty");
        expect(TEXT_NAMES).toContain("special");
        expect(TEXT_NAMES).toContain("long");
        expect(fixture.texts.empty).toBe("");
        // `loadAll`'s smoke strings are the fixture's first three texts, so its counts are checkable.
        expect(TEXT_NAMES.slice(0, 3).map((name) => materialize(fixture.texts[name]))).toEqual([...SMOKE_TEXTS]);
        for (const family of TOKENIZER_FAMILIES) {
            expect(Object.keys(fixture.families[family]).sort()).toEqual([...TEXT_NAMES].sort());
        }
    });
});

describe("native tiktoken patterns", () => {
    it.each(["cl100k_base", "o200k_base"] as const)(
        "%s loads a package-valid pattern JavaScript cannot compile and keeps package ids",
        async (family) => {
            const require = createRequire(import.meta.url);
            const data = require(`@dqbd/tiktoken/encoders/${family}.json`) as {
                bpe_ranks: string;
                special_tokens: Record<string, number>;
                pat_str: string;
            };
            const pattern = "\\p{L}++|\\p{N}{1,3}|[^\\p{L}\\p{N}]+";
            expect(() => new RegExp(pattern, "gu")).toThrow(SyntaxError);
            const native = new Tiktoken(data.bpe_ranks, data.special_tokens, pattern);
            const tokenizers = createTokenizers({ rootDir: REPO_ROOT });
            const original = data.pat_str;
            try {
                data.pat_str = pattern;
                await expect(tokenizers.load(family)).resolves.toBeUndefined();
                const text = "hello world 123, Ελληνικά " + "a".repeat(1100);
                const expected = native.encode(text);
                expect(Array.from(await tokenizers.encode(family, text))).toEqual(Array.from(expected));
                expect(await tokenizers.count(family, text)).toBe(expected.length);
            } finally {
                data.pat_str = original;
                native.free();
                await tokenizers.dispose();
            }
        },
    );
});

describe("the dispose contract", () => {
    const freeSpy = vi.spyOn(Tiktoken.prototype, "free");
    // The count starts at zero per test, whatever an earlier test in this file freed.
    beforeEach(() => {
        freeSpy.mockClear();
    });
    afterAll(() => freeSpy.mockRestore());

    it("concurrent dispose calls share one promise and free each loaded encoder once", async () => {
        const tokenizers = createTokenizers({ rootDir: REPO_ROOT });
        await tokenizers.load("cl100k_base");
        await tokenizers.load("claude");
        const first = tokenizers.dispose();
        const second = tokenizers.dispose();
        expect(second).toBe(first);
        // A second free of the web tokenizer would reject the disposal (`Tokenizer instance already deleted`).
        await expect(first).resolves.toBeUndefined();
        expect(freeSpy).toHaveBeenCalledTimes(1);
        expect(tokenizers.dispose()).toBe(first);
    });

    it("waits for a load that was pending when dispose began and frees its encoder once; the call is refused", async () => {
        const tokenizers = createTokenizers({ rootDir: REPO_ROOT });
        const pending = tokenizers.load("o200k_base");
        const disposal = tokenizers.dispose();
        await expect(pending).rejects.toThrow("The tokenizers are disposed");
        await expect(disposal).resolves.toBeUndefined();
        expect(freeSpy).toHaveBeenCalledTimes(1);
    });

    it("refuses every admission during and after dispose, constructing nothing", async () => {
        const tokenizers = createTokenizers({ rootDir: REPO_ROOT });
        await tokenizers.load("cl100k_base");
        const disposal = tokenizers.dispose();
        await expect(tokenizers.load("o200k_base")).rejects.toThrow("The tokenizers are disposed");
        await expect(tokenizers.count("cl100k_base", "x")).rejects.toThrow("The tokenizers are disposed");
        await disposal;
        await expect(tokenizers.encode("claude", "x")).rejects.toThrow("The tokenizers are disposed");
        await expect(tokenizers.load("cl100k_base")).rejects.toThrow("The tokenizers are disposed");
        expect(freeSpy).toHaveBeenCalledTimes(1);
    });

    it("an encode that resumes after dispose began is refused", async () => {
        const tokenizers = createTokenizers({ rootDir: REPO_ROOT });
        const encode = tokenizers.encode("cl100k_base", "hello world");
        const disposal = tokenizers.dispose();
        await expect(encode).rejects.toThrow("The tokenizers are disposed");
        await disposal;
        expect(freeSpy).toHaveBeenCalledTimes(1);
    });

    it("a failed load is not cached, does not poison the other families, and a retry succeeds", async () => {
        const root = makeTempRoot();
        const tokenizers = createTokenizers({ rootDir: root });
        const failure = tokenizers.load("claude");
        await expect(failure).rejects.toThrow(/Tokenizer payload claude\/claude\.json not found/);
        // The same rejected promise is not handed out again.
        await expect(tokenizers.load("claude")).rejects.toThrow(/not found/);
        // Another family and the module-wide factory queue are unaffected.
        expect(await tokenizers.count("cl100k_base", "hello world")).toBe(2);
        mkdirSync(path.join(root, "server/assets"), { recursive: true });
        symlinkSync(path.join(REPO_ROOT, "server/assets/token"), path.join(root, "server/assets/token"), "dir");
        const claude = fixture.families.claude.ascii as { ids: number[] };
        expect(Array.from(await tokenizers.encode("claude", "hello world"))).toEqual(claude.ids);
        expect(await tokenizers.count("llama", "hello world")).toBe(2);
        await expect(tokenizers.dispose()).resolves.toBeUndefined();
        expect(freeSpy).toHaveBeenCalledTimes(1);
    });

    it("dispose resolves when a load failed and nothing else was loaded", async () => {
        const tokenizers = createTokenizers({ rootDir: makeTempRoot() });
        await expect(tokenizers.load("GLM4")).rejects.toThrow(/not found/);
        await expect(tokenizers.dispose()).resolves.toBeUndefined();
        expect(freeSpy).not.toHaveBeenCalled();
    });
});

describe("payload resolution", () => {
    const PAYLOAD_DIR = "server/assets/token";

    function makePayloadRoot(): string {
        const root = makeTempRoot();
        mkdirSync(path.join(root, PAYLOAD_DIR, "x"), { recursive: true });
        writeFileSync(path.join(root, PAYLOAD_DIR, "x/y.bin"), Buffer.from([0, 1, 2, 255, 254, 3, 7]));
        return root;
    }

    it("resolves a payload under server/assets/token of the root", async () => {
        const root = makePayloadRoot();
        expect(await resolveTokenizerPayload(root, "x/y.bin")).toBe(path.join(root, PAYLOAD_DIR, "x/y.bin"));
    });

    it("reads the exact bytes into an ArrayBuffer of their own", async () => {
        const root = makePayloadRoot();
        const payload = await readTokenizerPayload(root, "x/y.bin");
        expect(payload).toBeInstanceOf(ArrayBuffer);
        expect(payload.byteLength).toBe(7);
        expect(Array.from(new Uint8Array(payload))).toEqual([0, 1, 2, 255, 254, 3, 7]);
        new Uint8Array(payload).fill(42);
        expect(Array.from(new Uint8Array(await readTokenizerPayload(root, "x/y.bin")))).toEqual([
            0, 1, 2, 255, 254, 3, 7,
        ]);
    });

    it("does not read the client's former public/token or dist/token copies and names the one candidate", async () => {
        const root = makeTempRoot();
        for (const dir of ["public/token", "dist/token"]) {
            mkdirSync(path.join(root, dir, "x"), { recursive: true });
            writeFileSync(path.join(root, dir, "x/y.bin"), Buffer.from([9, 9, 9]));
        }
        await expect(resolveTokenizerPayload(root, "x/y.bin")).rejects.toThrow(
            `Tokenizer payload x/y.bin not found in ${path.join(root, PAYLOAD_DIR, "x/y.bin")}`,
        );
        await expect(readTokenizerPayload(root, "x/y.bin")).rejects.toThrow("not found");
    });

    it.skipIf(process.getuid?.() === 0)(
        "an access error other than a missing file is reported, not read as missing",
        async () => {
            const root = makePayloadRoot();
            const locked = path.join(root, PAYLOAD_DIR, "x");
            chmodSync(locked, 0o000);
            try {
                await expect(resolveTokenizerPayload(root, "x/y.bin")).rejects.toMatchObject({ code: "EACCES" });
            } finally {
                chmodSync(locked, 0o755);
            }
        },
    );
});

// ---------------------------------------------------------------------------------------------
// The shared routing (`selectTokenizer`), the server counter (`createTokenCounter`), and the
// shared token arithmetic (`ChatTokenCounter`).
// ---------------------------------------------------------------------------------------------

/** A recording stand-in for the server tokenizers: the ids are the family's name length and the text's length. */
function stubTokenizers() {
    const calls: [string, string][] = [];
    const tokenizers = {
        encode: vi.fn<Tokenizers["encode"]>(async (family, text) => {
            calls.push([family, text]);
            return [family.length, text.length];
        }),
        count: vi.fn<Tokenizers["count"]>(async () => 2),
        dispose: async () => {},
    } satisfies Tokenizers;
    return { tokenizers, calls };
}

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

const family = (name: string): TokenizerChoice => ({ kind: "family", family: name as TokenizerFamily });

describe("selectTokenizer (the shared routing)", () => {
    const base = { aiModel: "gpt-5.5", customTokenizer: "tik", pluginTokenizer: "none", googleClaudeTokenizing: false };

    it("routes openrouter and reverse_proxy by customTokenizer, llama3 to its own family, unknown names to o200k_base", () => {
        const byName: Record<string, string> = {
            mistral: "mistral",
            llama: "llama",
            llama3: "llama3",
            novelai: "novelai",
            claude: "claude",
            novellist: "novellist",
            gemma: "gemma",
            cohere: "cohere",
            deepseek: "DeepSeek",
            "deepseek-v4": "DeepSeekV4",
            glm4: "GLM4",
            glm5: "GLM5",
            tik: "o200k_base",
            "": "o200k_base",
            nope: "o200k_base",
        };
        for (const aiModel of ["openrouter", "reverse_proxy"]) {
            for (const [name, expected] of Object.entries(byName)) {
                // The catalogue family and the Google toggle are ignored on this branch.
                expect(
                    selectTokenizer({
                        ...base,
                        aiModel,
                        customTokenizer: name,
                        modelTokenizer: LLMTokenizer.Claude,
                        googleClaudeTokenizing: true,
                    }),
                    `${aiModel} ${name}`,
                ).toEqual(family(expected));
            }
        }
    });

    it("routes a legacy plugin model (custom) by the provider's declared tokenizer; a missing provider counts with o200k_base", () => {
        const custom = (pluginTokenizer: string) =>
            selectTokenizer({ ...base, aiModel: "custom", pluginTokenizer, modelTokenizer: LLMTokenizer.Claude });
        expect(custom("none")).toEqual(family("o200k_base"));
        expect(custom("o200k_base")).toEqual(family("o200k_base"));
        expect(custom("cl100k_base")).toEqual(family("cl100k_base"));
        expect(custom("llama3")).toEqual(family("llama3"));
        expect(custom("claude")).toEqual(family("claude"));
        expect(custom("deepseek-v4")).toEqual(family("DeepSeekV4"));
        expect(custom("whatever")).toEqual(family("o200k_base"));
        expect(custom("custom")).toEqual({ kind: "pluginFunction" });
        // An empty declared tokenizer falls through to the catalogue family (as the client's `&& pluginTokenizer` did).
        expect(custom("")).toEqual(family("claude"));
        // A `pluginmodel:::` model is not `custom`: the catalogue family decides.
        expect(
            selectTokenizer({
                ...base,
                aiModel: "pluginmodel:::p",
                pluginTokenizer: "claude",
                modelTokenizer: LLMTokenizer.Unknown,
            }),
        ).toEqual(family("cl100k_base"));
    });

    it("switches custom and legacy plugin overrides between Llama 3 and Llama without changing catalogue defaults", () => {
        for (const aiModel of ["reverse_proxy", "openrouter", "custom"]) {
            const override = (name: string) =>
                selectTokenizer({
                    ...base,
                    aiModel,
                    customTokenizer: name,
                    pluginTokenizer: name,
                    modelTokenizer: LLMTokenizer.Claude,
                });
            expect(override("llama3")).toEqual(family("llama3"));
            expect(override("llama")).toEqual(family("llama"));
        }
        expect(selectTokenizer({ ...base, modelTokenizer: LLMTokenizer.Llama3 })).toEqual(family("cl100k_base"));
    });

    it("routes every catalogue family; GoogleCloud counts remotely only with googleClaudeTokenizing", () => {
        const byFamily: [LLMTokenizer, string][] = [
            [LLMTokenizer.NovelList, "novellist"],
            [LLMTokenizer.Claude, "claude"],
            [LLMTokenizer.NovelAI, "novelai"],
            [LLMTokenizer.Mistral, "mistral"],
            [LLMTokenizer.Llama, "llama"],
            [LLMTokenizer.tiktokenO200Base, "o200k_base"],
            [LLMTokenizer.Gemma, "gemma"],
            [LLMTokenizer.GoogleCloud, "gemma"],
            [LLMTokenizer.DeepSeek, "DeepSeek"],
            [LLMTokenizer.DeepSeekV4, "DeepSeekV4"],
            [LLMTokenizer.GLM4, "GLM4"],
            [LLMTokenizer.GLM5, "GLM5"],
            [LLMTokenizer.Cohere, "cohere"],
            [LLMTokenizer.Unknown, "cl100k_base"],
            [LLMTokenizer.tiktokenCl100kBase, "cl100k_base"],
            [LLMTokenizer.Llama3, "cl100k_base"],
            [LLMTokenizer.Local, "cl100k_base"],
        ];
        expect(byFamily.map(([value]) => value).sort((a, b) => a - b)).toEqual(
            Object.values(LLMTokenizer).sort((a, b) => a - b),
        );
        for (const [modelTokenizer, expected] of byFamily) {
            expect(selectTokenizer({ ...base, modelTokenizer }), String(modelTokenizer)).toEqual(family(expected));
            expect(selectTokenizer({ ...base, modelTokenizer, googleClaudeTokenizing: true })).toEqual(
                modelTokenizer === LLMTokenizer.GoogleCloud ? { kind: "googleCloud" } : family(expected),
            );
        }
    });
});
describe("createTokenCounter", () => {
    it("counts Google scopes locally with Gemma SentencePiece without fetching or reading or filling the encode cache", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        try {
            const { tokenizers } = stubTokenizers();
            const fetchImpl = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ totalTokens: 7 })));
            const counter = createTokenCounter({ tokenizers, fetchImpl });
            const google = scope({
                model: { tokenizer: LLMTokenizer.GoogleCloud, internalID: "gemini-3-flash-preview" },
                googleClaudeTokenizing: true,
                googleAccessToken: "test-google-key",
                useTokenizerCaching: true,
            });
            expect(await counter.countLocal("reply", google)).toBe(2);
            expect(await counter.countLocal("reply", google)).toBe(2);
            expect(fetchImpl).not.toHaveBeenCalled();
            // A local result must not become the next remote encode's cached answer.
            expect(await counter.count("reply", google)).toBe(7);
            expect(fetchImpl).toHaveBeenCalledTimes(1);
            // The remote result is now cached, but the local count still uses its own tokenizer.
            expect(await counter.countLocal("reply", google)).toBe(2);
            expect(tokenizers.count.mock.calls).toEqual([
                ["gemmaSentencePiece", "reply"],
                ["gemmaSentencePiece", "reply"],
                ["gemmaSentencePiece", "reply"],
            ]);
            expect(tokenizers.encode).not.toHaveBeenCalled();
            expect(await counter.count("reply", google)).toBe(7);
            expect(fetchImpl).toHaveBeenCalledTimes(1);
        } finally {
            vi.useRealTimers();
        }
    });

    it("counts family scopes like count while bypassing the encode cache in both directions", async () => {
        const { tokenizers } = stubTokenizers();
        const counter = createTokenCounter({ tokenizers });
        const selected = scope({ aiModel: "reverse_proxy", customTokenizer: "glm5", useTokenizerCaching: true });
        expect(await counter.countLocal("reply", selected)).toBe(2);
        expect(tokenizers.encode).not.toHaveBeenCalled();
        expect(await counter.count("reply", selected)).toBe(2);
        expect(await counter.count("reply", selected)).toBe(2);
        expect(await counter.countLocal("reply", selected)).toBe(2);
        expect(tokenizers.count.mock.calls).toEqual([
            ["GLM5", "reply"],
            ["GLM5", "reply"],
        ]);
        expect(tokenizers.encode).toHaveBeenCalledExactlyOnceWith("GLM5", "reply");
    });

    it("encodes with the routed family and counts the ids; caching off still serves a repeated count from memory", async () => {
        const { tokenizers, calls } = stubTokenizers();
        const counter = createTokenCounter({ tokenizers });
        expect(Array.from(await counter.encode("abc", scope({ model: { tokenizer: LLMTokenizer.Claude } })))).toEqual([
            6, 3,
        ]);
        expect(await counter.count("abcd", scope({ aiModel: "reverse_proxy", customTokenizer: "glm5" }))).toBe(2);
        expect(await counter.count("abcd", scope({ aiModel: "reverse_proxy", customTokenizer: "glm5" }))).toBe(2);
        expect(calls).toEqual([
            ["claude", "abc"],
            ["GLM5", "abcd"],
        ]);
    });

    it("never calls a legacy plugin's tokenizer function: a `custom` tokenizer counts with cl100k_base", async () => {
        const { tokenizers, calls } = stubTokenizers();
        const counter = createTokenCounter({ tokenizers });
        await counter.encode(
            "plugin text",
            scope({ aiModel: "custom", currentPluginProvider: "p", pluginTokenizer: "custom" }),
        );
        expect(calls).toEqual([["cl100k_base", "plugin text"]]);
    });

    it("a plugin provider is counted by its declared family; an absent provider by o200k_base", async () => {
        const { tokenizers, calls } = stubTokenizers();
        const counter = createTokenCounter({ tokenizers });
        await counter.encode("t", scope({ aiModel: "custom", currentPluginProvider: "p", pluginTokenizer: "mistral" }));
        await counter.encode("t", scope({ aiModel: "custom", currentPluginProvider: "gone", pluginTokenizer: "none" }));
        expect(calls).toEqual([
            ["mistral", "t"],
            ["o200k_base", "t"],
        ]);
    });

    it("reads a persistent count only once across models with the same tokenizer family", async () => {
        const { tokenizers } = stubTokenizers();
        const count = vi.fn<Tokenizers["count"]>().mockResolvedValue(2);
        const countCache = {
            get: vi.fn(() => 7),
            set: vi.fn(),
            close: vi.fn(),
        };
        const counter = createTokenCounter({ tokenizers: { ...tokenizers, count }, countCache });
        const first = scope({ aiModel: "model-a", model: { tokenizer: LLMTokenizer.Claude, internalID: "a" } });
        const second = scope({ aiModel: "model-b", model: { tokenizer: LLMTokenizer.Claude, internalID: "b" } });

        expect(await counter.count("shared text", first)).toBe(7);
        expect(await counter.count("shared text", second)).toBe(7);
        expect(await counter.count("shared text", { ...second, useTokenizerCaching: true })).toBe(7);
        expect(countCache.get).toHaveBeenCalledExactlyOnceWith(
            tokenCountCacheKey(tokenCountKey("claude", "shared text")),
        );
        expect(count).not.toHaveBeenCalled();
        expect(tokenizers.encode).not.toHaveBeenCalled();
    });

    it.each([
        ["Google", TOKEN_CACHE_SIZE],
        ["local", TOKEN_COUNT_LRU_SIZE],
    ] as const)(
        "reuses %s counts on ordered history scans larger than the %i-entry cache",
        async (source, capacity) => {
            const { tokenizers } = stubTokenizers();
            let fetches = 0;
            let reads = 0;
            const fetchImpl: typeof fetch = async (_url, init) => {
                fetches++;
                const { contents } = JSON.parse(String(init?.body));
                return Response.json({ totalTokens: Number(contents[0].parts[0].text) });
            };
            const countCache = {
                get: () => {
                    reads++;
                    return 7;
                },
                set: vi.fn(),
                close: vi.fn(),
            };
            const length = capacity * 1.2;
            const counter = createTokenCounter({ tokenizers, countCache, fetchImpl });
            const selected =
                source === "Google"
                    ? scope({
                          model: { tokenizer: LLMTokenizer.GoogleCloud, internalID: "model" },
                          googleClaudeTokenizing: true,
                          googleAccessToken: "test-google-key",
                      })
                    : scope();
            const texts = Array.from({ length }, (_, i) => String(i));
            const scan = async (history = texts) => {
                const results = [];
                for (const text of history) results.push(await counter.count(text, selected));
                return results;
            };
            const work = () => (source === "Google" ? fetches : reads);
            const first = await scan();
            expect(work()).toBe(length);
            for (let pass = 0; pass < 2; pass++) {
                const before = work();
                expect(await scan()).toEqual(first);
                // Each pass must miss the overflow. Allow some extra work for colliding eviction hints.
                expect(work() - before).toBeLessThan((length - capacity) * 1.25);
                expect(work() - before).toBeGreaterThanOrEqual(length - capacity);
            }
            // Even if the prefix fills every slot, two shorter scans must readmit its evicted texts.
            const prefix = texts.slice(0, capacity);
            for (let pass = 0; pass < 2; pass++) await scan(prefix);
            const before = work();
            expect(await scan(prefix)).toEqual(first.slice(0, prefix.length));
            expect(work()).toBe(before);
            if (source === "Google") expect(reads).toBe(0);
        },
    );

    describe("with useTokenizerCaching", () => {
        it("calls the set with two arguments and rejects an aborted cache hit", async () => {
            const { tokenizers } = stubTokenizers();
            const counter = createTokenCounter({ tokenizers });
            const cached = scope({ useTokenizerCaching: true });
            await counter.count("cached", cached);
            await counter.count("cached", cached);
            const reason = new Error("caller already left");
            await expect(counter.count("cached", cached, AbortSignal.abort(reason))).rejects.toBe(reason);
            expect(tokenizers.encode).toHaveBeenCalledExactlyOnceWith("o200k_base", "cached");
        });

        it("forwards a family count's signal and discards ids that arrive after abort", async () => {
            const { tokenizers } = stubTokenizers();
            const ids = deferred<number[]>();
            const encode = vi.mocked(tokenizers.encode).mockReturnValueOnce(ids.promise);
            const counter = createTokenCounter({ tokenizers });
            const cached = scope({ useTokenizerCaching: true });
            const caller = new AbortController();
            const pending = counter.count("retry", cached, caller.signal);
            expect(encode.mock.calls[0][2]).toBe(caller.signal);
            caller.abort(new Error("count no longer needed"));
            ids.resolve([11]);
            await expect(pending).rejects.toBe(caller.signal.reason);

            await expect(counter.count("retry", cached)).resolves.toBe(2);
            expect(encode).toHaveBeenCalledTimes(2);
        });

        it("answers a repeated text of the same scope from the cache and separates the scopes by every field", async () => {
            const { tokenizers, calls } = stubTokenizers();
            const counter = createTokenCounter({ tokenizers });
            const cached = scope({
                useTokenizerCaching: true,
                model: { tokenizer: LLMTokenizer.Claude, internalID: "a" },
            });
            const first = await counter.encode("same", cached);
            expect(await counter.encode("same", cached)).toBe(first);
            expect(calls).toHaveLength(1);
            // Each of these differs from `cached` in one key field: none hits.
            const variants: Partial<TokenCountScope>[] = [
                { aiModel: "other" },
                { customTokenizer: "claude" },
                { currentPluginProvider: "p" },
                { googleClaudeTokenizing: true },
                { model: { tokenizer: LLMTokenizer.Mistral, internalID: "a" } },
                { model: { tokenizer: LLMTokenizer.Claude, internalID: "b" } },
                { model: { tokenizer: LLMTokenizer.Claude } },
                { pluginTokenizer: "mistral" },
            ];
            for (const variant of variants) {
                await counter.encode("same", { ...cached, ...variant });
            }
            expect(calls).toHaveLength(1 + variants.length);
            // The text is part of the key too, and a different text of the same scope is cached on its own.
            await counter.encode("other", cached);
            await counter.encode("other", cached);
            expect(calls).toHaveLength(2 + variants.length);
        });

        it("keeps the last 1,500 entries (an LRU): the oldest is evicted and encoded again", async () => {
            const { tokenizers, calls } = stubTokenizers();
            const counter = createTokenCounter({ tokenizers });
            const cached = scope({ useTokenizerCaching: true });
            for (let i = 0; i < TOKEN_CACHE_SIZE; i++) {
                await counter.encode(`t${i}`, cached);
            }
            await counter.encode("t0", cached);
            expect(calls).toHaveLength(TOKEN_CACHE_SIZE);
            // One more distinct text evicts the least recently used (`t1`, since `t0` was just read).
            await counter.encode("overflow", cached);
            await counter.encode("t0", cached);
            expect(calls).toHaveLength(TOKEN_CACHE_SIZE + 1);
            await counter.encode("t1", cached);
            expect(calls).toHaveLength(TOKEN_CACHE_SIZE + 2);
        });

        it("evicts the least recently used ids by bytes and skips oversized key-and-id entries", async () => {
            const { tokenizers } = stubTokenizers();
            const counter = createTokenCounter({ tokenizers });
            const cached = scope({ useTokenizerCaching: true });
            const entryBytes = TOKEN_ID_CACHE_MAX_ENTRY_BYTES / 2;
            // Leave room for each short key while keeping the next entry over the total byte budget.
            const ids = new Uint32Array((entryBytes - 1024) / Uint32Array.BYTES_PER_ELEMENT);
            const entries = Math.floor(TOKEN_ID_CACHE_MAX_BYTES / entryBytes);
            const encode = vi.mocked(tokenizers.encode).mockResolvedValue(ids);
            for (let index = 0; index < entries; index++) {
                await counter.encode(`entry ${index}`, cached);
            }
            await counter.encode("entry 0", cached);
            expect(encode).toHaveBeenCalledTimes(entries);

            encode.mockClear();
            await counter.encode("overflow", cached);
            await counter.encode("entry 0", cached);
            await counter.encode("entry 1", cached);
            expect(encode.mock.calls).toEqual([
                ["o200k_base", "overflow"],
                ["o200k_base", "entry 1"],
            ]);

            // Each ID buffer fills the entry budget before the nonempty key is counted.
            const oversized = [
                new Uint32Array(TOKEN_ID_CACHE_MAX_ENTRY_BYTES / Uint32Array.BYTES_PER_ELEMENT),
                new Array<number>(TOKEN_ID_CACHE_MAX_ENTRY_BYTES / 8).fill(1),
            ];
            for (const [index, ids] of oversized.entries()) {
                encode.mockClear().mockResolvedValue(ids);
                const text = `oversized ${index}`;
                await expect(counter.encode(text, cached)).resolves.toHaveLength(ids.length);
                await expect(counter.encode(text, cached)).resolves.toHaveLength(ids.length);
                expect(encode).toHaveBeenCalledTimes(2);
            }
        });

        it("serves concurrent scopes each from its own route", async () => {
            const { tokenizers, calls } = stubTokenizers();
            const counter = createTokenCounter({ tokenizers });
            const claude = scope({ useTokenizerCaching: true, model: { tokenizer: LLMTokenizer.Claude } });
            const mistral = scope({ useTokenizerCaching: true, model: { tokenizer: LLMTokenizer.Mistral } });
            const results = await Promise.all([
                counter.count("x", claude),
                counter.count("x", mistral),
                counter.count("x", claude),
                counter.count("xy", mistral),
            ]);
            expect(results).toEqual([2, 2, 2, 2]);
            expect(calls.map(([family, text]) => `${family}:${text}`).sort()).toEqual([
                "claude:x",
                "claude:x",
                "mistral:x",
                "mistral:xy",
            ]);
        });
    });

    describe("Google's countTokens", () => {
        const google = (fields: Partial<TokenCountScope> = {}) =>
            scope({
                aiModel: "gemini-3-flash-preview",
                model: { tokenizer: LLMTokenizer.GoogleCloud, internalID: "gemini-3-flash-preview" },
                googleClaudeTokenizing: true,
                googleAccessToken: "secret-token",
                ...fields,
            });
        const ok = (totalTokens: number) => new Response(JSON.stringify({ totalTokens }), { status: 200 });

        it("posts the text to the model's countTokens endpoint with the server token and counts totalTokens", async () => {
            const { tokenizers, calls } = stubTokenizers();
            const fetchImpl = vi.fn(async () => ok(7));
            const counter = createTokenCounter({ tokenizers, fetchImpl: fetchImpl as unknown as typeof fetch });
            expect(await counter.count("count me", google())).toBe(7);
            expect(calls).toEqual([]);
            expect(fetchImpl).toHaveBeenCalledTimes(1);
            const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
            expect(url).toBe(
                "https://generativelanguage.googleapis.com/v1beta/models/gemini-3-flash-preview:countTokens?key=secret-token",
            );
            expect(init).toEqual({
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ contents: [{ parts: [{ text: "count me" }] }] }),
                signal: expect.any(AbortSignal),
            });
        });

        it("rejects a missing count without caching it and accepts an explicit zero", async () => {
            const { tokenizers } = stubTokenizers();
            const fetchImpl = vi
                .fn<typeof fetch>()
                .mockResolvedValueOnce(Response.json({}))
                .mockResolvedValueOnce(ok(7))
                .mockResolvedValueOnce(ok(0));
            const counter = createTokenCounter({ tokenizers, fetchImpl });

            await expect(counter.count("retry", google())).rejects.toThrow("Invalid Google token count");
            expect(await counter.count("retry", google())).toBe(7);
            expect(await counter.count("explicit zero", google())).toBe(0);
            expect(fetchImpl).toHaveBeenCalledTimes(3);
        });

        it("uses an uncached local fallback while the flat Google key is absent", async () => {
            const { tokenizers } = stubTokenizers();
            const count = vi.fn<Tokenizers["count"]>().mockResolvedValue(3);
            const fetchImpl = vi.fn<typeof fetch>(async () => ok(7));
            const counter = createTokenCounter({ tokenizers: { ...tokenizers, count }, fetchImpl });
            const { signal } = new AbortController();
            const fallback = vi.fn();
            for (const googleAccessToken of [undefined, "", "  "]) {
                const selected = google({ googleAccessToken, useTokenizerCaching: true });
                expect(await counter.count("retry", selected, signal, fallback)).toBe(3);
            }
            expect(count).toHaveBeenCalledWith("gemmaSentencePiece", "retry", signal);
            expect(fetchImpl).not.toHaveBeenCalled();
            expect(await counter.count("retry", google(), signal, fallback)).toBe(7);
            expect(fetchImpl).toHaveBeenCalledTimes(1);
            expect(fallback).toHaveBeenCalledTimes(3);
        });

        it("falls back to the Gemma SentencePiece tokenizer on a non-200 answer, without caching it", async () => {
            const { tokenizers } = stubTokenizers();
            const fetchImpl = vi.fn(async () => new Response("quota", { status: 429 }));
            const counter = createTokenCounter({ tokenizers, fetchImpl: fetchImpl as unknown as typeof fetch });
            expect(await counter.count("fallback", google())).toBe(2);
            expect(await counter.count("fallback", google())).toBe(2);
            expect(tokenizers.count.mock.calls).toEqual([
                ["gemmaSentencePiece", "fallback", expect.any(AbortSignal)],
                ["gemmaSentencePiece", "fallback", expect.any(AbortSignal)],
            ]);
            expect(tokenizers.encode).not.toHaveBeenCalled();
            expect(fetchImpl).toHaveBeenCalledTimes(2);
        });

        it("retries Google after a local fallback even with tokenizer caching enabled", async () => {
            const { tokenizers } = stubTokenizers();
            const fetchImpl = vi
                .fn<typeof fetch>()
                .mockResolvedValueOnce(new Response("unavailable", { status: 503 }))
                .mockResolvedValueOnce(ok(19));
            const counter = createTokenCounter({ tokenizers, fetchImpl });
            const selected = google({ useTokenizerCaching: true });

            expect(await counter.count("recovering endpoint", selected)).toBe(2);
            expect(await counter.count("recovering endpoint", selected)).toBe(19);
            expect(await counter.count("recovering endpoint", selected)).toBe(19);
            expect(tokenizers.count).toHaveBeenCalledExactlyOnceWith(
                "gemmaSentencePiece",
                "recovering endpoint",
                expect.any(AbortSignal),
            );
            expect(fetchImpl).toHaveBeenCalledTimes(2);
        });

        it("rejects on a network error, as the client did", async () => {
            const { tokenizers } = stubTokenizers();
            const counter = createTokenCounter({
                tokenizers,
                fetchImpl: (async () => {
                    throw new TypeError("fetch failed");
                }) as unknown as typeof fetch,
            });
            await expect(counter.count("x", google())).rejects.toThrow("fetch failed");
        });

        describe("the request deadline", () => {
            beforeEach(() => {
                vi.useFakeTimers();
            });
            afterEach(() => {
                vi.useRealTimers();
            });

            function heldCounts() {
                const requests: { text: string; signal: AbortSignal; resolve: (response: Response) => void }[] = [];
                const fetchImpl = vi.fn<typeof fetch>(
                    (_url, init) =>
                        new Promise<Response>((resolve, reject) => {
                            const signal = init!.signal!;
                            const body = JSON.parse(String(init!.body));
                            requests.push({ text: body.contents[0].parts[0].text, signal, resolve });
                            signal.addEventListener("abort", () => reject(signal.reason), { once: true });
                        }),
                );
                return { requests, fetchImpl };
            }

            it.each(["finishes", "leaves"] as const)(
                "shares the fallback until the remaining caller %s",
                async (last) => {
                    const { tokenizers } = stubTokenizers();
                    const started = deferred<AbortSignal | undefined>();
                    const tokens = deferred<number>();
                    const count = tokenizers.count.mockImplementation((_family, _text, signal) => {
                        started.resolve(signal);
                        return tokens.promise;
                    });
                    const fetchImpl = vi.fn<typeof fetch>(async () => new Response("quota", { status: 429 }));
                    const counter = createTokenCounter({ tokenizers, fetchImpl });
                    const left = new AbortController();
                    const right = new AbortController();
                    const withdrawn = counter.count("shared", google(), left.signal);
                    const remaining = counter.count("shared", google(), right.signal);
                    const settled = Promise.allSettled([withdrawn, remaining]);
                    try {
                        const fallbackSignal = await started.promise;
                        expect(fallbackSignal).toBe(fetchImpl.mock.calls[0][1]?.signal);
                        left.abort(new Error("first caller left"));
                        await expect(withdrawn).rejects.toBe(left.signal.reason);
                        expect(fallbackSignal?.aborted).toBe(false);
                        if (last === "leaves") {
                            right.abort(new Error("last caller left"));
                            await expect(remaining).rejects.toBe(right.signal.reason);
                            expect(fallbackSignal?.reason).toBe(right.signal.reason);
                        } else {
                            tokens.resolve(3);
                            await expect(remaining).resolves.toBe(3);
                        }
                        expect(count).toHaveBeenCalledExactlyOnceWith("gemmaSentencePiece", "shared", fallbackSignal);
                    } finally {
                        tokens.resolve(0);
                        await settled;
                    }
                },
            );

            it("shares in-flight counts by text and model and aborts the request only when its last caller aborts", async () => {
                const { tokenizers } = stubTokenizers();
                const { requests, fetchImpl } = heldCounts();
                const counter = createTokenCounter({ tokenizers, fetchImpl });
                const first = new AbortController();
                const survivor = new AbortController();
                const withdrawn = counter.count("shared", google(), first.signal);
                const surviving = counter.count("shared", google(), survivor.signal);
                const otherModel = counter.count(
                    "shared",
                    google({
                        model: { tokenizer: LLMTokenizer.GoogleCloud, internalID: "model-B" },
                    }),
                );
                const settled = Promise.allSettled([withdrawn, surviving, otherModel]);
                try {
                    expect(fetchImpl).toHaveBeenCalledTimes(2);
                    const reason = new Error("one caller left");
                    first.abort(reason);
                    await expect(withdrawn).rejects.toBe(reason);
                    expect(requests[0].signal.aborted).toBe(false);
                    requests[0].resolve(ok(7));
                    requests[1].resolve(ok(19));
                    await expect(surviving).resolves.toBe(7);
                    await expect(otherModel).resolves.toBe(19);
                } finally {
                    first.abort();
                    survivor.abort();
                    for (const request of requests) request.resolve(ok(1));
                    await settled;
                }

                const left = new AbortController();
                const right = new AbortController();
                const a = counter.count("cancel shared", google(), left.signal);
                const b = counter.count("cancel shared", google(), right.signal);
                const canceled = Promise.allSettled([a, b]);
                try {
                    expect(fetchImpl).toHaveBeenCalledTimes(3);
                    const reasonA = new Error("first left");
                    left.abort(reasonA);
                    await expect(a).rejects.toBe(reasonA);
                    expect(requests[2].signal.aborted).toBe(false);

                    const reasonB = new Error("last left");
                    right.abort(reasonB);
                    await expect(b).rejects.toBe(reasonB);
                    expect(requests[2].signal.aborted).toBe(true);
                    expect(requests[2].signal.reason).toBe(reasonB);
                } finally {
                    left.abort();
                    right.abort();
                    for (const request of requests) request.resolve(ok(1));
                    await canceled;
                }
            });

            it("keeps at most eight Google count requests active and skips a withdrawn count before its retry", async () => {
                const { tokenizers, calls } = stubTokenizers();
                const { requests, fetchImpl } = heldCounts();
                const counter = createTokenCounter({ tokenizers, fetchImpl });
                const caller = new AbortController();
                const count = (index: number) => counter.count(`item ${index}`, google(), caller.signal);
                const counts = Array.from({ length: 8 }, (_, i) => count(i));
                const leaving = new AbortController();
                const withdrawn = counter.count("item 9", google(), leaving.signal);
                counts.push(count(8));
                const reason = new Error("text edited while queued");
                leaving.abort(reason);
                // The retry joins the back of the queue, behind the still-waiting item 8.
                counts.push(count(9));
                const settled = Promise.allSettled([...counts, withdrawn]);
                const answer = (request: (typeof requests)[number]) =>
                    request.resolve(ok(Number(request.text.slice(5)) + 1));
                try {
                    await expect(withdrawn).rejects.toBe(reason);
                    expect(fetchImpl).toHaveBeenCalledTimes(8);
                    answer(requests[0]);
                    await vi.advanceTimersByTimeAsync(0);
                    expect(requests.slice(8).map(({ text }) => text)).toEqual(["item 8"]);
                    answer(requests[1]);
                    await vi.advanceTimersByTimeAsync(0);
                    expect(requests.slice(8).map(({ text }) => text)).toEqual(["item 8", "item 9"]);
                    expect(requests[9].signal.aborted).toBe(false);
                    for (const request of requests.slice(2)) answer(request);
                    await expect(Promise.all(counts)).resolves.toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
                    expect(fetchImpl).toHaveBeenCalledTimes(10);
                    expect(calls).toEqual([]);
                } finally {
                    caller.abort();
                    for (const request of requests) answer(request);
                    await settled;
                }
            });

            it("rejects a pending count with the caller's exact abort reason without a local fallback", async () => {
                const { tokenizers, calls } = stubTokenizers();
                const fetchImpl = vi.fn<typeof fetch>(
                    (_url, init) =>
                        new Promise<Response>((_resolve, reject) => {
                            const signal = init?.signal;
                            signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
                        }),
                );
                const counter = createTokenCounter({ tokenizers, fetchImpl });
                const caller = new AbortController();
                const reason = new Error("The tab edited the text");
                const count = counter.count("count me", google(), caller.signal);
                const rejected = vi.fn();
                void count.catch(rejected);
                expect(fetchImpl).toHaveBeenCalledTimes(1);

                caller.abort(reason);
                await vi.advanceTimersByTimeAsync(0);
                expect(rejected).toHaveBeenCalledTimes(1);
                await expect(count).rejects.toBe(reason);
                expect(calls).toEqual([]);
            });

            it("keeps the 30 second deadline when the caller's signal never aborts", async () => {
                const { tokenizers, calls } = stubTokenizers();
                const fetchImpl = vi.fn<typeof fetch>(
                    (_url, init) =>
                        new Promise<Response>((_resolve, reject) => {
                            const signal = init?.signal;
                            signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
                        }),
                );
                const counter = createTokenCounter({ tokenizers, fetchImpl });
                const caller = new AbortController();
                const resolved = vi.fn();
                const rejected = vi.fn();
                void counter.count("count me", google(), caller.signal).then(resolved, rejected);

                await vi.advanceTimersByTimeAsync(GOOGLE_COUNT_TIMEOUT_MS - 1);
                expect(resolved).not.toHaveBeenCalled();
                expect(rejected).not.toHaveBeenCalled();

                await vi.advanceTimersByTimeAsync(1);
                expect(resolved).not.toHaveBeenCalled();
                expect(rejected).toHaveBeenCalledTimes(1);
                const [error] = rejected.mock.calls[0];
                expect(error).toBeInstanceOf(Error);
                expect(error.message).toBe("The Google token count timed out after 30 seconds");
                expect(caller.signal.aborted).toBe(false);
                expect(calls).toEqual([]);
            });

            it.each(["headers", "body"] as const)(
                "rejects count at 30 seconds without a local fallback while waiting for response %s",
                async (phase) => {
                    const { tokenizers, calls } = stubTokenizers();
                    const fetchImpl = vi.fn<typeof fetch>((_url, init) => {
                        const signal = init?.signal;
                        if (phase === "headers") {
                            return new Promise<Response>((_resolve, reject) => {
                                signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
                            });
                        }
                        // Headers arrive immediately; the body stays open until the request is aborted.
                        return Promise.resolve(
                            new Response(
                                new ReadableStream({
                                    start(controller) {
                                        signal?.addEventListener("abort", () => controller.error(signal.reason), {
                                            once: true,
                                        });
                                    },
                                }),
                            ),
                        );
                    });
                    const counter = createTokenCounter({ tokenizers, fetchImpl });
                    const resolved = vi.fn();
                    const rejected = vi.fn();
                    void counter.count("count me", google()).then(resolved, rejected);
                    const signal = fetchImpl.mock.calls[0][1]?.signal;
                    expect(signal).toBeInstanceOf(AbortSignal);
                    expect(GOOGLE_COUNT_TIMEOUT_MS).toBe(30_000);

                    await vi.advanceTimersByTimeAsync(GOOGLE_COUNT_TIMEOUT_MS - 1);
                    expect(resolved).not.toHaveBeenCalled();
                    expect(rejected).not.toHaveBeenCalled();
                    expect(signal?.aborted).toBe(false);

                    await vi.advanceTimersByTimeAsync(1);
                    expect(resolved).not.toHaveBeenCalled();
                    expect(rejected).toHaveBeenCalledTimes(1);
                    const [error] = rejected.mock.calls[0];
                    expect(error).toBeInstanceOf(Error);
                    expect(error).not.toBeInstanceOf(DOMException);
                    expect(error.message).toMatch(/Google token count timed out/i);
                    expect(error.message).not.toMatch(/timeout/i);
                    expect(signal?.aborted).toBe(true);
                    expect(calls).toEqual([]);
                },
            );

            it("does not abort a successful count after its deadline", async () => {
                const { tokenizers, calls } = stubTokenizers();
                const fetchImpl = vi.fn<typeof fetch>(async () => ok(7));
                const counter = createTokenCounter({ tokenizers, fetchImpl });
                expect(await counter.count("count me", google())).toBe(7);
                const signal = fetchImpl.mock.calls[0][1]?.signal;
                expect(signal).toBeInstanceOf(AbortSignal);

                await vi.advanceTimersByTimeAsync(GOOGLE_COUNT_TIMEOUT_MS);
                expect(signal?.aborted).toBe(false);
                expect(calls).toEqual([]);
            });
        });

        it("does not count remotely without googleClaudeTokenizing (the gemma family counts)", async () => {
            const { tokenizers, calls } = stubTokenizers();
            const fetchImpl = vi.fn();
            const counter = createTokenCounter({ tokenizers, fetchImpl: fetchImpl as unknown as typeof fetch });
            await counter.encode("local", google({ googleClaudeTokenizing: false }));
            expect(calls).toEqual([["gemma", "local"]]);
            expect(fetchImpl).not.toHaveBeenCalled();
        });

        it("caches a successful count by text and model, with the tokenizer cache on or off", async () => {
            const { tokenizers } = stubTokenizers();
            const fetchImpl = vi.fn(async (url: string) => ok(url.includes("model-A") ? 7 : 19));
            const counter = createTokenCounter({ tokenizers, fetchImpl: fetchImpl as unknown as typeof fetch });
            const a = google({ model: { tokenizer: LLMTokenizer.GoogleCloud, internalID: "model-A" } });
            expect(await counter.count("same text", a)).toBe(7);
            expect(await counter.count("same text", a)).toBe(7);
            expect(await counter.count("same text", { ...a, useTokenizerCaching: true })).toBe(7);
            expect(fetchImpl).toHaveBeenCalledTimes(1);
        });

        it("keeps ab with model c separate from a with model bc in both in-flight counts and cached counts", async () => {
            const { tokenizers } = stubTokenizers();
            const fetchImpl = vi.fn<typeof fetch>(async (url) =>
                ok(new URL(String(url)).pathname === "/v1beta/models/c:countTokens" ? 7 : 19),
            );
            const counter = createTokenCounter({ tokenizers, fetchImpl });
            const c = google({ model: { tokenizer: LLMTokenizer.GoogleCloud, internalID: "c" } });
            const bc = google({ model: { tokenizer: LLMTokenizer.GoogleCloud, internalID: "bc" } });

            await expect(Promise.all([counter.count("ab", c), counter.count("a", bc)])).resolves.toEqual([7, 19]);
            expect(fetchImpl).toHaveBeenCalledTimes(2);

            expect(await counter.count("ab", c)).toBe(7);
            expect(await counter.count("a", bc)).toBe(19);
            expect(fetchImpl).toHaveBeenCalledTimes(2);
        });

        it("two scopes that resolve one aiModel to different models count separately, cached or not", async () => {
            // The two-scope case: the cache key carries the model's internalID.
            const { tokenizers } = stubTokenizers();
            const fetchImpl = vi.fn(async (url: string) => ok(url.includes("model-A") ? 7 : 19));
            const counter = createTokenCounter({ tokenizers, fetchImpl: fetchImpl as unknown as typeof fetch });
            const a = google({
                aiModel: "xcustom:::same",
                model: { tokenizer: LLMTokenizer.GoogleCloud, internalID: "model-A" },
                useTokenizerCaching: true,
            });
            const b = { ...a, model: { tokenizer: LLMTokenizer.GoogleCloud, internalID: "model-B" } };
            expect(await counter.count("same text", a)).toBe(7);
            expect(await counter.count("same text", b)).toBe(19);
            expect(await counter.count("same text", { ...b, useTokenizerCaching: false })).toBe(19);
            expect(await counter.count("same text", a)).toBe(7);
            expect(fetchImpl.mock.calls.map(([url]) => new URL(url as string).pathname)).toEqual([
                "/v1beta/models/model-A:countTokens",
                "/v1beta/models/model-B:countTokens",
            ]);
        });
    });
});

describe("ChatTokenCounter (the shared token arithmetic)", () => {
    const make = (
        chatAdditionalTokens: number,
        useName: "name" | "noName",
        host: Partial<ConstructorParameters<typeof ChatTokenCounter>[2]> = {},
    ) =>
        new ChatTokenCounter(chatAdditionalTokens, useName, {
            count: async (text) => text.length,
            supportsInlayImage: () => true,
            gptVisionQuality: () => "high",
            ...host,
        });

    it("counts the content plus the additional tokens, and the name plus one when names are counted", async () => {
        const message = { role: "user" as const, content: "hello", name: "ab" };
        expect(await make(3, "name").tokenizeChat(message)).toBe(5 + 3 + 2 + 1);
        expect(await make(3, "noName").tokenizeChat(message)).toBe(5 + 3);
        expect(await make(0, "name").tokenizeChat({ role: "user", content: "" })).toBe(0);
    });

    it("never submits thoughts to the text counter", async () => {
        const message = { role: "assistant" as const, content: "hi", thoughts: ["abc", "d"] };
        const count = vi.fn(async (text: string) => text.length);
        const counter = make(1, "noName", { count });
        expect(await counter.tokenizeChat(message)).toBe(3);
        expect(count).toHaveBeenCalledExactlyOnceWith("hi");
        expect(await counter.tokenizeChat({ ...message, thoughts: [] })).toBe(3);
    });

    it("counts an image by the model's rule (the GPT-4o tile fallback for a host without a model): 85 plus 170 per 512-pixel tile after the documented downscaling, with no per-image overhead", () => {
        const counter = make(3, "noName");
        const image = (width?: number, height?: number) => ({ type: "image" as const, base64: "", width, height });
        expect(counter.tokenizeMultiModal(image(512, 512))).toBe(85 + 170);
        expect(counter.tokenizeMultiModal(image(1024, 1024))).toBe(85 + 4 * 170);
        // Over 768 on the shorter side: fit within 2048, then the shorter side to 768 and the other
        // floored (768 x 1536: six tiles), not the inherited one-side clamp that kept the height at 2000.
        expect(counter.tokenizeMultiModal(image(1000, 2000))).toBe(85 + 6 * 170);
        expect(counter.tokenizeMultiModal(image(2000, 1000))).toBe(85 + 6 * 170);
        // Missing dimensions count as a 512 x 512 image: one tile.
        expect(counter.tokenizeMultiModal(image())).toBe(85 + 170);
    });

    it("counts an image at low vision quality as the model's base tokens, and as the additional tokens when inlay images are unsupported", () => {
        const image = { type: "image" as const, base64: "", width: 4000, height: 4000 };
        expect(make(3, "noName", { gptVisionQuality: () => "low" }).tokenizeMultiModal(image)).toBe(85);
        expect(
            make(3, "noName", { supportsInlayImage: () => false, gptVisionQuality: () => "low" }).tokenizeMultiModal(
                image,
            ),
        ).toBe(3);
        // An unset quality counts as high: 4000 x 4000 fits within 2048, then 768 x 768, four tiles.
        expect(make(3, "noName", { gptVisionQuality: () => undefined }).tokenizeMultiModal(image)).toBe(85 + 4 * 170);
    });

    it("charges images only on the message containing them and excludes thoughts", async () => {
        const counter = make(1, "name");
        const message = {
            role: "user" as const,
            content: "abc",
            multimodals: [
                { type: "image" as const, base64: "", width: 512, height: 512 },
                { type: "image" as const, base64: "", width: 1024, height: 1024 },
            ],
            thoughts: ["ignored"],
        };
        expect(await counter.tokenizeChat(message)).toBe(3 + 1 + (85 + 170) + (85 + 4 * 170));
        expect(await counter.tokenizeChat({ role: "assistant", content: "de", name: "n" })).toBe(2 + 1 + 1 + 1);
    });
});

it("varies token encode responses on Accept-Encoding and preserves no-store", async () => {
    const worker = vi.spyOn(tokenizerWorkers, "createWorkerTokenizers").mockReturnValue({
        encode: async () => Uint32Array.of(7, 11, 13),
        count: async () => 3,
        countVoyage: async () => 0,
        dispose: async () => {},
    } satisfies WorkerTokenizers);
    onTestFinished(() => worker.mockRestore());
    const client = await createResourceTestClient();
    onTestFinished(client.close);
    const response = await client.json("/api/tokens/encode", { tokenizer: "tik", text: "hello" });
    expect(response.status).toBe(200);
    expect(response.headers.get("vary")).toContain("Accept-Encoding");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ ids: [7, 11, 13] });
});
