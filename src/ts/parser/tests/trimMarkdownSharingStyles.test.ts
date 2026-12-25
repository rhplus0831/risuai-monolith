import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import DOMPurify from "dompurify";
import css from "@adobe/css-tools";
import { ParseMarkdown, trimMarkdown, trimMarkdownSharingStyles } from "../parser.svelte";
import { ChatStyleRegistry } from "../chatStyles";
import * as chatStyleSyntax from "../chatStyleSyntax";
import { setChatVar } from "../chatVar.svelte";
import { selectChat } from "../../storage/chatStore.svelte";
import { resetRecords } from "../../storage/records.svelte";
import { selectCharacter } from "../../storage/selection.svelte";
import { settings } from "../../storage/settingsViews.svelte";
import { installFlatDatabaseWithChats } from "../../storage/tests/installFlatDatabase";
import {
    BILINGUAL_MUTED_CLASS,
    BILINGUAL_PAIR_CLASS,
    pruneEmptyBilingualPairs,
    pruneEmptyBilingualPairsIn,
} from "../../translator/bilingualInterleave";

//#region module mocks

vi.mock(
    import("../../storage/database.svelte"),
    () =>
        ({
            appVer: "1234.5.67",
        }) as unknown as typeof import("../../storage/database.svelte"),
);

vi.mock(import("../../globalApi.svelte"), async () =>
    (await import("../../tests/globalApiMock")).createGlobalApiMock({ getFileSrc: () => Promise.resolve("") }),
);

// `stores.svelte` runs module effects over the selection and the chat; nothing under test reads it.
vi.mock(import("../../stores.svelte"), async () => (await import("src/ts/tests/storesMock")).createStoresMock({}));

//#endregion

// `trimMarkdownSharingStyles`: `trimMarkdown`'s tree with the shareable styles' CSS
// handed out and an inert comment left in their place; `trimMarkdown` itself is unchanged.

// Decoding a style runs the real parser, whose CBS budget (`CLIENT_CBS_LIMITS`) allows 2 s of
// `performance.now()` per parse; a starved test worker could reach it and get the decoder's fallback.
// A stopped clock leaves only the work limit, which these small sheets never reach.
beforeEach(() => {
    vi.spyOn(performance, "now").mockReturnValue(0);
});
afterEach(() => {
    vi.restoreAllMocks();
});

const SCOPED = ".chattext .x-risu-mybox{color:red;}";
const notrim = (text: string) => ParseMarkdown(text, null, "notrim");
const parseHtml = (html: string) => {
    const root = document.createElement("div");
    root.innerHTML = html;
    return root;
};

describe("trimMarkdownSharingStyles", () => {
    it("hands out a decoded style's CSS and leaves an inert placeholder; trimMarkdown keeps the copy", async () => {
        const md = await notrim('<style>.mybox { color: red; }</style><div class="mybox">hello</div>');
        const shared = trimMarkdownSharingStyles(md);
        expect(shared.styles).toEqual([{ css: SCOPED, attributes: [] }]);
        expect(shared.html).toContain("<style>/**/</style>");
        expect(shared.html).toContain('<div class="x-risu-mybox">hello</div>');
        expect(shared.html).not.toContain(SCOPED);
        expect(trimMarkdown(md)).toContain(`<style>${SCOPED}</style>`);
    });

    it("takes a style an earlier trim restored (the rendered-translation path)", async () => {
        const restored = await ParseMarkdown(
            '<style>.mybox { color: red; }</style><div class="mybox">hello</div>',
            null,
            "back",
        );
        expect(restored).toContain(`<style>${SCOPED}</style>`);
        const shared = trimMarkdownSharingStyles(restored);
        expect(shared.styles).toEqual([{ css: SCOPED, attributes: [] }]);
        expect(shared.html).toContain("<style>/**/</style>");
    });

    it("shares an attributed style with its sanitized attributes, the placeholder keeping them", async () => {
        const md = await notrim('<style media="all">.probe { color: blue }</style><span class="probe">x</span>');
        const shared = trimMarkdownSharingStyles(md);
        expect(shared.styles).toEqual([
            { css: ".chattext .x-risu-probe{color:blue;}", attributes: [["media", "all"]] },
        ]);
        expect(shared.html).toContain('<style media="all">/**/</style>');
    });

    it("returns the styles in document order", async () => {
        const md = await notrim("<style>.a { color: red }</style>\n\n<p>x</p>\n\n<style>.b { color: blue }</style>");
        expect(trimMarkdownSharingStyles(md).styles.map((style) => style.css)).toEqual([
            ".chattext .x-risu-a{color:red;}",
            ".chattext .x-risu-b{color:blue;}",
        ]);
    });

    it.each([
        ["@layer", "@layer c2a { .probe { color: red } }", "@layer c2a{.chattext .x-risu-probe{color:red;}}"],
        [
            "layer()",
            "@import url(https://fonts.bunny.net/css) layer(a);",
            "@import url(https://fonts.bunny.net/css) layer(a);",
        ],
    ])("keeps a prepared sheet with %s inline", async (_name, css, scoped) => {
        const md = await notrim(`<STYLE>${css}</STYLE><span class="probe">x</span>`);
        const shared = trimMarkdownSharingStyles(md);
        expect(shared.styles).toEqual([]);
        expect(shared.html).toContain(`<style>${scoped}</style>`);
    });

    it("uses the CSS error fallback for unsupported scope syntax", async () => {
        const previous = settings.ui.returnCSSError;
        try {
            settings.ui.returnCSSError = false;
            const shared = trimMarkdownSharingStyles(
                await notrim("<style>@scope { .probe { color: red } }</style><p>x</p>"),
            );
            expect(shared.styles).toEqual([]);
            expect(shared.html).not.toContain("<style");
            expect(parseHtml(shared.html).textContent.trim()).toBe("x");
        } finally {
            settings.ui.returnCSSError = previous;
        }
    });

    it("keeps an empty style untouched", () => {
        const shared = trimMarkdownSharingStyles("<style></style><p>x</p>");
        expect(shared.styles).toEqual([]);
        expect(shared.html).toBe("<style></style><p>x</p>");
    });

    it.each(["RISU-STYLE", "risu-style"])("restores and shares %s regardless of tag case", (tag) => {
        const hex = Buffer.from(".probe{color:red}").toString("hex");
        const html = `<${tag}>${hex}</${tag}>`;
        expect(trimMarkdownSharingStyles(html)).toEqual({
            html: "<style>/**/</style>",
            styles: [{ css: ".chattext .x-risu-probe{color:red;}", attributes: [] }],
        });
        expect(trimMarkdown(html)).toBe("<style>.chattext .x-risu-probe{color:red;}</style>");
    });

    it("runs prepare on the tree before taking the styles out, so a side holding only a style is kept", () => {
        const side = `<div class="${BILINGUAL_MUTED_CLASS}"><style>.chattext .x-risu-x{color:blue;}</style></div>`;
        const html = `<style>.chattext p{color:red;}</style><div class="${BILINGUAL_PAIR_CLASS}"><p>Hello</p>${side}</div>`;
        const legacy = pruneEmptyBilingualPairs(trimMarkdown(html));
        expect(legacy).toContain(side);

        const shared = trimMarkdownSharingStyles(html, pruneEmptyBilingualPairsIn);
        expect(shared.styles.map((style) => style.css)).toEqual([
            ".chattext p{color:red;}",
            ".chattext .x-risu-x{color:blue;}",
        ]);
        expect(shared.html).toBe(legacy.replaceAll(/<style>[^<]*<\/style>/g, "<style>/**/</style>"));
    });

    it("renders a body without styles as trimMarkdown does", () => {
        const html = "<p>Hello <b>there</b></p>";
        expect(trimMarkdownSharingStyles(html)).toEqual({ html: trimMarkdown(html), styles: [] });
        expect(trimMarkdownSharingStyles("")).toEqual({ html: "", styles: [] });
    });

    it("keeps foreign-namespace styles inline in their own namespace instead of sharing them as HTML sheets", () => {
        const svgNs = "http://www.w3.org/2000/svg";
        const htmlNs = "http://www.w3.org/1999/xhtml";
        const doc = new DOMParser().parseFromString("", "text/html");
        const body = doc.createElement("body");

        const svg = doc.createElementNS(svgNs, "svg");
        const svgStyle = doc.createElementNS(svgNs, "style");
        svgStyle.textContent = "a{x:<img src=x onerror=alert(1)>}";
        svg.appendChild(svgStyle);

        const htmlStyle = doc.createElement("style");
        htmlStyle.textContent = ".probe{color:red}";

        body.append(svg, htmlStyle);
        vi.spyOn(DOMPurify, "sanitize").mockReturnValueOnce(body as never);

        const shared = trimMarkdownSharingStyles(
            "<svg><style>a{x:&lt;img src=x onerror=alert(1)&gt;}</style></svg><style>.probe{color:red}</style>",
        );
        expect(shared.styles).toEqual([{ css: ".chattext .x-risu-probe{color:red;}", attributes: [] }]);

        const restoredSvgStyle = body.querySelector("svg style");
        expect(restoredSvgStyle).not.toBeNull();
        expect(restoredSvgStyle!.namespaceURI).toBe(svgNs);
        expect(restoredSvgStyle!.textContent).toBe(".chattext a{x:<img src=x onerror=alert(1)>;}");

        const placeholderHtmlStyle = body.querySelector("body > style");
        expect(placeholderHtmlStyle).not.toBeNull();
        expect(placeholderHtmlStyle!.namespaceURI).toBe(htmlNs);
        expect(placeholderHtmlStyle!.textContent).toBe("/**/");
    });
});

describe("CSS preparation cache", () => {
    beforeEach(() => {
        installFlatDatabaseWithChats({
            returnCSSError: false,
            characters: [
                {
                    chaId: "style-cache-character",
                    type: "character",
                    defaultVariables: "",
                    chats: [{ id: "style-cache-chat", scriptstate: { $color: "red" } }],
                },
            ],
        });
        selectCharacter("style-cache-character");
        selectChat("style-cache-character", "style-cache-chat");
    });

    afterEach(() => {
        selectCharacter(null);
        resetRecords();
    });

    it("prepares thirty identical row styles once and shares one registry sheet across both trim APIs", async () => {
        const md = await notrim("<style>.cache-repeated{color:red}</style>");
        const expected = ".chattext .x-risu-cache-repeated{color:red;}";
        const parse = vi.spyOn(css, "parse");
        const registry = new ChatStyleRegistry();
        try {
            for (let row = 0; row < 30; row++) {
                const result = trimMarkdownSharingStyles(md);
                expect(result.styles).toEqual([{ css: expected, attributes: [] }]);
                expect(parseHtml(result.html).querySelector("style")?.textContent).toBe("/**/");
                registry.acquire(result.styles[0], row, 0);
            }
            expect(parse).toHaveBeenCalledTimes(1);
            expect(Array.from(registry.container.children, (sheet) => sheet.textContent)).toEqual([expected]);
            expect(parseHtml(trimMarkdown(md)).querySelector("style")?.textContent).toBe(expected);
            expect(parse).toHaveBeenCalledTimes(1);
        } finally {
            registry.destroy();
        }
    });

    it("evaluates CBS for every row and keys preparations by its exact CSS output", async () => {
        const md = await notrim("<style>.cache-variable{color:{{getvar::color}}}</style>");
        const parse = vi.spyOn(css, "parse");
        const registry = new ChatStyleRegistry();
        try {
            const red = trimMarkdownSharingStyles(md);
            registry.acquire(red.styles[0], 0, 0);
            expect(setChatVar("color", "blue")).toBe(true);
            const blue = trimMarkdownSharingStyles(md);
            registry.acquire(blue.styles[0], 1, 0);

            expect(parse).toHaveBeenCalledTimes(2);
            expect(red.styles).toEqual([{ css: ".chattext .x-risu-cache-variable{color:red;}", attributes: [] }]);
            expect(blue.styles).toEqual([{ css: ".chattext .x-risu-cache-variable{color:blue;}", attributes: [] }]);
            expect(Array.from(registry.container.children, (sheet) => sheet.textContent).sort()).toEqual([
                ".chattext .x-risu-cache-variable{color:blue;}",
                ".chattext .x-risu-cache-variable{color:red;}",
            ]);

            // Different raw CSS with the same evaluated text reuses the blue preparation.
            const literal = await notrim("<style>.cache-variable{color:blue}</style>");
            expect(parseHtml(trimMarkdown(literal)).querySelector("style")?.textContent).toBe(
                ".chattext .x-risu-cache-variable{color:blue;}",
            );
            expect(parse).toHaveBeenCalledTimes(2);
        } finally {
            registry.destroy();
        }
    });

    it("leaves macros in every style as text with literalStyles and still evaluates them for a chat row", async () => {
        const style = '<style>.literal-macro::before{content:"{{getvar::color}}"}</style>';
        const encoded = await notrim(style);
        expect(encoded).toContain("<risu-style>");
        const trimmed = (md: string, literal: boolean) => trimMarkdown(md, undefined, literal);
        const scoped = (text: string) => `.chattext .x-risu-literal-macro::before{content:"${text}";}`;
        // In turn, so neither caller may find the other's text in the style caches.
        for (let round = 0; round < 2; round++) {
            for (const md of [encoded, style, `<template>${style}</template>`]) {
                expect(trimmed(md, true)).toContain(scoped("{{getvar::color}}"));
                expect(trimmed(md, false)).toContain(scoped("red"));
            }
        }
    });

    it("retains 256 preparations and evicts the least recently used after a cache hit", async () => {
        const rows = await Promise.all(
            Array.from({ length: 257 }, (_, index) => notrim(`<style>.cache-entry-${index}{color:red}</style>`)),
        );
        const parse = vi.spyOn(css, "parse");
        const restore = (index: number) => {
            expect(trimMarkdownSharingStyles(rows[index]).styles).toEqual([
                { css: `.chattext .x-risu-cache-entry-${index}{color:red;}`, attributes: [] },
            ]);
        };

        for (let index = 0; index < 256; index++) restore(index);
        expect(parse).toHaveBeenCalledTimes(256);
        restore(0);
        expect(parse).toHaveBeenCalledTimes(256);
        restore(256);
        expect(parse).toHaveBeenCalledTimes(257);
        restore(0);
        expect(parse).toHaveBeenCalledTimes(257);
        restore(1);
        expect(parse).toHaveBeenCalledTimes(258);
    });

    // A row closes its sheets again with every streamed text, and reading 200 KB took longer than all the rest.
    it("reads the addresses of a large sheet once for all rows", async () => {
        const rules = Array.from(
            { length: 300 },
            (_, i) => `.large-${i}{background:url(https://files.example/${i}.png)}`,
        );
        const row = async (text: string) => notrim(`<style>${rules.join("")}</style>\n\n${text}`);
        const rows = [await row("one"), await row("two")];
        const read = vi.spyOn(chatStyleSyntax, "cssAddresses");
        const [first, second] = rows.map((md) => trimMarkdownSharingStyles(md).styles[0].css);
        expect(first.match(/data:image\/svg\+xml;held=/g)).toHaveLength(300);
        expect(first).not.toContain("files.example");
        expect(second).toBe(first);
        expect(parseHtml(trimMarkdown(rows[0])).querySelector("style")!.textContent).toBe(first);
        expect(read).toHaveBeenCalledTimes(1);
    });

    it("closes a large sheet anew when a server is no longer approved", async () => {
        // css-tools takes this `@import` for a part of the page's name, so the scoping does not remove it.
        const rules = `@page a;@import url(https://styles.example/a.css);@page{margin:0}.a{content:"${"x".repeat(10_000)}"}`;
        const row = await notrim(`<style>${rules}</style>`);
        settings.ui.allowedCssImportHosts = ["styles.example"];
        expect(trimMarkdownSharingStyles(row).styles[0].css).toContain("(https://styles.example/a.css)");
        settings.ui.allowedCssImportHosts = [];
        expect(trimMarkdownSharingStyles(row).styles[0].css).not.toContain("styles.example");
    });

    it("keeps no more than 4 MB of closed sheets, the newest ones", async () => {
        const sheet = (name: string) =>
            `<style>.${name}{background:url(data:image/png;base64,${"A".repeat(400_000)})}</style>`;
        const rows = await Promise.all(["one", "two", "three"].map((name) => notrim(sheet(name))));
        const read = vi.spyOn(chatStyleSyntax, "cssAddresses");
        const reads = (row: number) => {
            read.mockClear();
            trimMarkdownSharingStyles(rows[row]);
            return read.mock.calls.length;
        };
        expect([0, 1, 1, 0].map(reads)).toEqual([1, 1, 0, 0]);
        expect([2, 2, 1, 0].map(reads)).toEqual([1, 0, 0, 1]);
    });

    it("evicts the least recently used preparation above 4 MiB of UTF-16 keys and values", () => {
        // Each entry is 1.5 MiB including both strings at two bytes per code unit.
        // Two fit; three exceed 4 MiB even though their keys alone, values alone, or UTF-16
        // code-unit counts without the byte multiplier would fit.
        const entries = ["a", "b", "c"].map((name) => {
            const rule = `.cache-bytes-${name}{content:""}`;
            const scopedRule = `.chattext .x-risu-cache-bytes-${name}{content:"";}`;
            const baseBytes = (rule.length + scopedRule.length) * 2;
            // Each value code unit appears in both key and value, costing four bytes.
            const value = "x".repeat(Math.floor((1.5 * 1024 * 1024 - baseBytes) / 4));
            const text = `.cache-bytes-${name}{content:"${value}"}`;
            return {
                md: `<risu-style>${Buffer.from(text).toString("hex")}</risu-style>`,
                expected: `.chattext .x-risu-cache-bytes-${name}{content:"${value}";}`,
            };
        });
        const parse = vi.spyOn(css, "parse");
        const restore = (index: number) => {
            const result = trimMarkdownSharingStyles(entries[index].md);
            expect(result.styles).toHaveLength(1);
            // Keep a failure from printing megabytes of CSS.
            expect(result.styles[0].css === entries[index].expected).toBe(true);
        };

        restore(0);
        restore(1);
        expect(parse).toHaveBeenCalledTimes(2);
        restore(0);
        expect(parse).toHaveBeenCalledTimes(2);
        restore(2);
        expect(parse).toHaveBeenCalledTimes(3);
        restore(0);
        expect(parse).toHaveBeenCalledTimes(3);
        restore(1);
        expect(parse).toHaveBeenCalledTimes(4);
    });

    it("returns a sheet larger than 4 MiB correctly without retaining its preparation", () => {
        const rule = '.cache-oversized{content:""}';
        const scopedRule = '.chattext .x-risu-cache-oversized{content:"";}';
        const baseBytes = (rule.length + scopedRule.length) * 2;
        const value = "x".repeat(Math.floor((4 * 1024 * 1024 - baseBytes) / 4) + 1);
        const text = `.cache-oversized{content:"${value}"}`;
        const md = `<risu-style>${Buffer.from(text).toString("hex")}</risu-style>`;
        const expected = `.chattext .x-risu-cache-oversized{content:"${value}";}`;
        const parse = vi.spyOn(css, "parse");

        const shared = trimMarkdownSharingStyles(md);
        expect(parseHtml(shared.html).querySelector("style")?.textContent).toBe("/**/");
        expect(shared.styles).toHaveLength(1);
        expect(shared.styles[0].css === expected).toBe(true);
        expect(parse).toHaveBeenCalledTimes(1);
        const restored = parseHtml(trimMarkdown(md));
        expect(restored.querySelectorAll("style")).toHaveLength(1);
        expect(restored.querySelector("style")?.textContent === expected).toBe(true);
        expect(parse).toHaveBeenCalledTimes(2);
    });

    it("retries broken CSS and reads the current error setting on each render", async () => {
        const md = await notrim("<style>.cache-broken{color:red;</style>");
        const parse = vi.spyOn(css, "parse");

        settings.ui.returnCSSError = true;
        const error = parseHtml(trimMarkdown(md));
        expect(error.textContent.trim()).toMatch(/^CSS ERROR: .+/);
        expect(error.querySelector("style, risu-style")).toBeNull();
        expect(parse).toHaveBeenCalledTimes(1);

        settings.ui.returnCSSError = false;
        const hidden = trimMarkdownSharingStyles(md);
        expect(hidden.styles).toEqual([]);
        const empty = parseHtml(hidden.html);
        expect(empty.textContent.trim()).toBe("");
        expect(empty.querySelector("style, risu-style")).toBeNull();
        expect(parse).toHaveBeenCalledTimes(2);
    });
});
