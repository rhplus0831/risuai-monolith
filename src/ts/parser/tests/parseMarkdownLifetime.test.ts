import hljs from "highlight.js/lib/core";
import { flushSync } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("src/ts/stores.svelte", async () => (await import("src/ts/tests/storesMock")).createStoresMock());
vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
vi.mock("src/ts/parser/transformClient", async (importOriginal) => ({
    ...(await importOriginal<typeof import("src/ts/parser/transformClient")>()),
    captureTransform: vi.fn(() => null),
    serverProcessScript: vi.fn(async (_char: unknown, data: string) => ({ data, emoChanged: false })),
}));

import { language } from "src/lang";
import { getFileSrc } from "src/ts/globalApi.svelte";
import * as inlays from "src/ts/process/files/inlays";
import { characterList, selectedCharacter } from "src/ts/storage/characterStore.svelte";
import { patchRawCharacter } from "src/ts/storage/records.svelte";
import { selectCharacter } from "src/ts/storage/selection.svelte";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import { invalidateFileSrcCache, ParseMarkdown, risuChatParser, risuChatParserForDisplay } from "../parser.svelte";
import { isTransient } from "../renderErrors";
import { serverProcessScript, type CapturedTransform } from "../transformClient";

const transform: CapturedTransform = {
    chatRef: { chaId: "c", chatId: "chat-c" },
    context: {
        characterId: "c",
        chatId: "chat-c",
        presetId: "preset",
        modelPresetId: "model-preset",
        personaId: "persona",
        selectedPersonaId: "persona",
    },
    pluginContext: undefined,
    generation: 0,
    cacheGeneration: 0,
    noCache: false,
    locked: false,
    installVersion: 0,
    hadUnackedWork: false,
    mixedDisplay: false,
};

beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getFileSrc)
        .mockReset()
        .mockImplementation(async (path) => path);
    vi.spyOn(inlays, "getInlayMedia").mockResolvedValue(null);
    installFlatDatabase({
        legacyMediaFindings: false,
        hideAllImages: false,
        enabledModules: [],
        modules: [],
        characters: [
            { chaId: "c", type: "character", name: "C", additionalAssets: [], emotionImages: [], customscript: [] },
        ],
    });
    selectCharacter("c");
    flushSync();
});

afterEach(() => vi.restoreAllMocks());

describe("ParseMarkdown render lifetime", () => {
    it("renders archived chat text without running its captured display transform", async () => {
        patchRawCharacter("c", [["type", "group"]]);
        const owner = characterList()[0];
        if (owner?.type !== "group") throw new Error("Missing archived owner fixture");

        const html = await ParseMarkdown("**Archived text**", owner, "normal", -1, {}, transform);

        expect(html).toContain("<strong>Archived text</strong>");
        expect(serverProcessScript).not.toHaveBeenCalled();
    });

    it("keeps the newest 2,000 file sources after rendering 3,000 assets and clears them on invalidation", async () => {
        const char = selectedCharacter();
        if (char?.type !== "character") throw new Error("Missing character fixture");
        const assets: [string, string, string][] = Array.from({ length: 3000 }, (_, index) => [
            `cached-${index}`,
            `assets/file-src-cache-${index}.png`,
            "png",
        ]);
        char.additionalAssets = assets;
        const reads = new Map<string, number>();
        vi.mocked(getFileSrc).mockImplementation(async (path) => {
            reads.set(path, (reads.get(path) ?? 0) + 1);
            return path;
        });
        const render = async (items: typeof assets) => {
            const html = await ParseMarkdown(
                items.map(([name]) => `{{img::${name}}}`).join("\n"),
                char,
                "normal",
                -1,
                {},
                null,
            );
            const output = document.createElement("div");
            output.innerHTML = html;
            expect([...output.querySelectorAll("img")].map((image) => image.getAttribute("src"))).toEqual(
                items.map(([, path]) => path),
            );
        };

        invalidateFileSrcCache();
        try {
            await render(assets);
            const oncePerPath = new Map(assets.map(([, path]) => [path, 1]));
            expect(reads).toEqual(oncePerPath);

            const newest = assets.slice(-2000);
            await render(newest);
            expect(reads).toEqual(oncePerPath);

            const oldest = assets.slice(0, -2000);
            await render(oldest);
            for (const [, path] of oldest) {
                expect(reads.get(path), path).toBe(2);
            }

            invalidateFileSrcCache();
            reads.clear();
            await render(assets);
            expect(reads).toEqual(oncePerPath);
        } finally {
            invalidateFileSrcCache();
        }
    });

    it("rejects an abort during the first language import without highlighting or importing the next language", async () => {
        expect(hljs.getLanguage("python")).toBeUndefined();
        expect(hljs.getLanguage("rust")).toBeUndefined();
        let releaseImport!: () => void;
        const heldImport = new Promise<void>((resolve) => (releaseImport = resolve));
        let importStarted!: () => void;
        const importEntered = new Promise<void>((resolve) => (importStarted = resolve));
        const secondLanguageImport = vi.fn();
        vi.doMock("highlight.js/lib/languages/python", async (importOriginal) => {
            importStarted();
            await heldImport;
            return importOriginal<typeof import("highlight.js/lib/languages/python")>();
        });
        vi.doMock("highlight.js/lib/languages/rust", async (importOriginal) => {
            secondLanguageImport();
            return importOriginal<typeof import("highlight.js/lib/languages/rust")>();
        });
        const highlight = vi.spyOn(hljs, "highlight");
        const markdown = '```python\nprint("hello")\n```\n\n```rust\nfn main() {}\n```';
        const controller = new AbortController();
        const abort = new DOMException("Render cancelled", "AbortError");

        try {
            const parsing = ParseMarkdown(markdown, "c", "normal", -1, {}, null, controller.signal);
            await importEntered;
            const rejection = expect(parsing).rejects.toBe(abort);
            controller.abort(abort);
            releaseImport();

            await rejection;
            expect(secondLanguageImport).not.toHaveBeenCalled();
            expect(highlight).not.toHaveBeenCalled();

            const html = await ParseMarkdown(markdown, "c", "normal", -1, {}, null);
            const output = document.createElement("div");
            output.innerHTML = html;
            const blocks = [...output.querySelectorAll("pre.hljs code")];
            expect(blocks.map((block) => block.textContent)).toEqual(['print("hello")\n', "fn main() {}\n"]);
            expect(blocks.every((block) => block.querySelector("span[class^='hljs-']"))).toBe(true);
            expect(secondLanguageImport).toHaveBeenCalledTimes(1);
            expect(highlight).toHaveBeenCalledTimes(2);
        } finally {
            releaseImport();
            vi.doUnmock("highlight.js/lib/languages/python");
            vi.doUnmock("highlight.js/lib/languages/rust");
            hljs.unregisterLanguage("python");
            hljs.unregisterLanguage("rust");
        }
    });

    it("marks a rejected inlay record read as transient", async () => {
        const failure = new Error("Inlay record unavailable");
        vi.mocked(inlays.getInlayMedia).mockRejectedValueOnce(failure);
        const parsing = ParseMarkdown("{{inlay::missing-record}}", "c", "normal", -1, {}, null);
        await expect(parsing).rejects.toSatisfy(isTransient);
        expect(inlays.getInlayMedia).toHaveBeenCalledExactlyOnceWith("missing-record");
        expect(getFileSrc).toHaveBeenCalledTimes(0);
        expect(serverProcessScript).toHaveBeenCalledTimes(0);
    });

    it.each(["additional asset", "inlay image"])(
        "marks a rejected %s file source read as transient",
        async (source) => {
            const asset =
                source === "additional asset" ? "assets/rejected-additional.png" : "assets/rejected-inlay.png";
            const char = selectedCharacter();
            if (char?.type !== "character") throw new Error("Missing character fixture");
            char.additionalAssets = [["picture", asset, "png"]];
            vi.mocked(inlays.getInlayMedia).mockResolvedValueOnce({ type: "image", asset });
            vi.mocked(getFileSrc).mockRejectedValueOnce(new TypeError("Asset unavailable"));
            const macro = source === "additional asset" ? "{{img::picture}}" : "{{inlay::picture}}";
            await expect(ParseMarkdown(macro, char, "normal", -1, {}, null)).rejects.toSatisfy(isTransient);
            expect(getFileSrc).toHaveBeenCalledExactlyOnceWith(asset);
            expect(inlays.getInlayMedia).toHaveBeenCalledTimes(source === "inlay image" ? 1 : 0);
            expect(serverProcessScript).toHaveBeenCalledTimes(0);
        },
    );

    it("rejects a cancellation in the first asset read before running scripts or caching its URL", async ({
        onTestFinished,
    }) => {
        const char = selectedCharacter();
        if (char?.type !== "character") throw new Error("Missing character fixture");
        const asset = "assets/abort-first-pass.png";
        char.additionalAssets = [["picture", asset, "png"]];
        const controller = new AbortController();
        const abort = new DOMException("Asset render superseded", "AbortError");
        onTestFinished(invalidateFileSrcCache);
        vi.mocked(getFileSrc).mockImplementationOnce(async () => {
            controller.abort(abort);
            return "assets/aborted-url.png";
        });

        await expect(
            ParseMarkdown("{{img::picture}}", char, "normal", -1, {}, transform, controller.signal),
        ).rejects.toBe(abort);
        expect(getFileSrc).toHaveBeenCalledExactlyOnceWith(asset);
        expect(serverProcessScript).not.toHaveBeenCalled();
        expect(inlays.getInlayMedia).not.toHaveBeenCalled();

        const output = document.createElement("div");
        output.innerHTML = await ParseMarkdown("{{img::picture}}", char, "normal", -1, {}, null);
        expect(output.querySelector("img")?.getAttribute("src")).toBe(asset);
    });
});

describe("message tag scans", () => {
    const render = (data: string, metadata = { reusable: true, hasStyles: false, blockedImports: [] }) =>
        ParseMarkdown(data, null, "notrim", -1, {}, null, undefined, { metadata });

    it("preserves repeated unmatched thought markers", async () => {
        const source = "<Thoughts>".repeat(24) + "still streaming";
        const html = await render(source);
        expect(html).toContain(source);
    });

    it("collapses only outer matched thoughts, even under an unmatched opener", async () => {
        const html = await render(
            "<Thoughts>pending<Thoughts>a<Thoughts>b</Thoughts>c</Thoughts><Thoughts>d</Thoughts>",
        );
        expect(html).toContain("<Thoughts>pending<details>");
        expect(html).toContain("</summary>a<Thoughts>b</Thoughts>c</details><details>");
        expect(html).toContain("</summary>d</details>");
    });

    it.each([
        ["style", "<style>"],
        ["tool_call", "<tool_call>"],
        ["pre-hljs-placeholder", '<pre-hljs-placeholder lang="js">'],
    ])("leaves unfinished %s tags intact", async (tag, opener) => {
        const source = opener.repeat(8) + "pending";
        const metadata = { reusable: true, hasStyles: false, blockedImports: [] };
        const html = await render(source, metadata);
        expect(html).toContain(tag === "tool_call" ? "&lt;tool_call&gt;".repeat(8) + "pending" : source);
        if (tag === "style") expect(metadata).toMatchObject({ hasStyles: true, reusable: false });
    });

    it("closes an empty language fence before intervening prose and the next fence", async () => {
        const output = document.createElement("div");
        output.innerHTML = await ParseMarkdown(
            "```js\n```\n\n**between**\n\n```js\nconst a = 1;\n```",
            null,
            "normal",
            -1,
            {},
            null,
        );
        expect([...output.querySelectorAll("pre.hljs code")].map((block) => block.textContent)).toEqual([
            "",
            "const a = 1;\n",
        ]);
        expect(output.querySelector("p strong")?.textContent).toBe("between");
    });

    it("keeps repeated fences and tool names in order and preserves trailing text", async () => {
        const fence = "```unknown\nline 1\nline 2\n```\n\n";
        const tool = "<tool_call>id\uf100Harbor\uf100arg</tool_call>";
        const html = await render(fence + tool + fence + "done");
        const code = "<pre><code>line 1\nline 2\n</code></pre>";
        expect(html.split(code)).toEqual(["", expect.stringContaining("Harbor"), expect.stringContaining("done")]);
    });
});

describe("codeblock macro display", () => {
    /** The rendered message, its text evaluated for display first, as a chat row does. */
    const show = async (text: string) => {
        const output = document.createElement("div");
        output.innerHTML = await ParseMarkdown(risuChatParserForDisplay(text), null, "normal", -1, {}, null);
        return output;
    };
    const blocks = (output: HTMLElement) => [...output.querySelectorAll("pre code")].map((block) => block.textContent);

    it.each<[title: string, lang: string, written: string, shown?: string]>([
        ["quotes and comparisons", "js", `if (a < b && c > 'd') say("it's", \`e\`);`],
        ["curly quotes", "none", "“double” ‘single’"],
        ["line breaks, blank lines and indentation", "js", "  a();\n\n\tb();\n    c();"],
        ["double colons", "none", "std::vector<int>::iterator i = ::a::b;"],
        ["Markdown syntax", "none", "# a\n- *b* __c__ `d` [e](f)\n> g -- (c) ..."],
        ["formulas", "none", "$$x^2$$ and $$\n\\frac{1}{2}\n$$"],
        ["markup that closes the block", "html", "</code></pre></pre-hljs-placeholder><b>x</b>"],
        ["entity text", "none", "&lt; &amp;lt; &amp; &amp;amp; &gt; &quot; &#39; &copy;"],
        ["entity text in a highlighted language", "html", "<b>&lt;i&gt; &amp;lt;</b>"],
        ["a language without highlighting", "c#", 'var a = "b";'],
        ["an empty language", "", 'a < "b"'],
        ["an empty body", "js", ""],
        ["unpaired surrogates", "js", "a\ud800<\udc00 b"],
        ["a language that would end the tag", 'j"s', 'a < "b"'],
        ["text escaped by a block", "none", "{{#escape}}{a}(b){{/escape}}", "{a}(b)"],
        [
            "text escaped by character macros",
            "none",
            '{{displayescapedanglebracketopen}}b{{displayescapedanglebracketclose}} "{{displayescapedcolon}}"',
            '<b> ":"',
        ],
    ])("shows the code as written, evaluated now or stored earlier: %s", async (_title, lang, written, shown) => {
        const macro = `Before\n\n{{codeblock::${lang}::${written}}}\n\nafter`;
        for (const text of [macro, risuChatParser(macro)]) {
            const output = await show(text);
            expect(blocks(output)).toEqual([shown ?? written]);
            output.querySelector("pre")!.remove();
            expect(output.textContent!.trim().split(/\s+/)).toEqual(["Before", "after"]);
        }
    });

    it.each([
        ["inline code", (tag: string) => `Type \`${tag}\` here.`],
        ["a fence", (tag: string) => `\`\`\`\n${tag}\n\`\`\``],
    ])("keeps a placeholder tag typed in %s as text, alone and beside a code block", async (_title, quote) => {
        const tag = '<pre-hljs-placeholder lang="js">a "b" $$c$$</pre-hljs-placeholder>';
        const codes = (output: HTMLElement) =>
            [...output.querySelectorAll("code")].map((code) => code.textContent!.trim());
        expect(codes(await show(quote(tag)))).toEqual([tag]);

        const block = '{{codeblock::js::d < "e"}}';
        expect(codes(await show(`${quote(tag)}\n\n${block}`))).toEqual([tag, 'd < "e"']);
        expect(codes(await show(`${block}\n\n${quote(tag)}`))).toEqual(['d < "e"', tag]);
    });

    it("shows risuerror code as written in an error box, evaluated now or stored earlier", async () => {
        const code = 'a < b && "c" &lt;';
        const macro = `{{codeblock::risuerror::${code}}}`;
        for (const text of [macro, risuChatParser(macro)]) {
            const output = await show(text);
            expect(blocks(output)).toEqual([]);
            // The sanitizer prefixes the class.
            const boxes = [...output.querySelectorAll(".x-risu-risu-error")];
            expect(boxes.map((box) => box.textContent)).toEqual([language.error + code]);
            expect(boxes[0].querySelector("h1")?.textContent).toBe(language.error);
        }
    });

    it("shows the plain code when highlight.js cannot be loaded", async () => {
        vi.doMock("highlight.js/lib/core", () => {
            throw new Error("Highlighter unavailable");
        });
        vi.resetModules();
        try {
            const parser = await import("../parser.svelte");
            (await import("src/ts/storage/tests/installFlatDatabase")).installFlatDatabase({ characters: [] });
            const output = document.createElement("div");
            output.innerHTML = await parser.ParseMarkdown(
                parser.risuChatParser('{{codeblock::js::if (a < b) say("*c*");\n&lt;}}'),
                null,
                "normal",
                -1,
                {},
                null,
            );
            expect(blocks(output)).toEqual(['if (a < b) say("*c*");\n&lt;']);
        } finally {
            vi.doUnmock("highlight.js/lib/core");
            vi.resetModules();
        }
    });
});
