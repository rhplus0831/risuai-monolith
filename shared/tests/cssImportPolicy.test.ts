// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
    classifyCssImport,
    extractCssImportUrl,
    MAX_ALLOWED_CSS_IMPORT_HOSTS,
    normalizeAllowedCssImportHosts,
    normalizeCssImportHost,
} from "../cssImportPolicy.ts";

describe("CSS import target extraction", () => {
    it.each([
        ['"https://example.com/a.css" screen and (min-width: 1px)', "https://example.com/a.css"],
        ["'https://example.com/a.css' layer(theme) supports(display: grid)", "https://example.com/a.css"],
        ['URL ( "https://example.com/a.css" ) layer(theme)', "https://example.com/a.css"],
        ["url(https://example.com/a.css) print", "https://example.com/a.css"],
        [String.raw`url(https://example.com/a\)b.css)`, "https://example.com/a)b.css"],
        [String.raw`"https://example.com/a\"b.css"`, 'https://example.com/a"b.css'],
        [String.raw`"\68 ttps://example.com/a.css"`, "https://example.com/a.css"],
        [String.raw`url(\64 ata:text/css,body)`, "data:text/css,body"],
        ['"https://example.com/a\\\n.css"', "https://example.com/a.css"],
    ])("extracts %s", (raw, expected) => expect(extractCssImportUrl(raw)).toBe(expected));

    it.each([
        '"unterminated',
        "'bad\\",
        "url(a",
        'url("a)',
        'url("a" junk)',
        "url(a b)",
        "url(a(b))",
        '"a"junk',
        '"a\nb"',
        "url()",
        '""',
        "https://example.com/a.css",
        '"a"; @import "b"',
        String.raw`url(\0)`,
    ])("rejects malformed target %s", (raw) => expect(extractCssImportUrl(raw)).toBeNull());
});

describe("CSS import policy", () => {
    it.each([
        '"data:text/css,body{color:red}"',
        "'data:text/css,body'",
        'url("data:text/css,body")',
        "url(DATA:text/css,body)",
        '"  DaTa:text/css,body  "',
        String.raw`"\64 ata:text/css,body"`,
        String.raw`url(\000064ata:text/css,body)`,
        '"http://example.com/a.css"',
        '"javascript:alert(1)"',
        '"blob:https://example.com/id"',
        '"file:///etc/a.css"',
        '"/relative.css"',
        '"//example.com/a.css"',
        '"https://user:pass@example.com/a.css"',
        '"https://user@example.com/a.css"',
        '"https://127.0.0.1/a.css"',
        '"https://[::1]/a.css"',
        '"https://localhost/a.css"',
        '"https://app.localhost/a.css"',
        '"https://cdn.jsdelivr.net/gh/projectnoonnu/../../evil/a.css"',
        '"https://cdn.jsdelivr.net/gh/projectnoonnu/%2e%2e/%2E%2e/evil/a.css"',
        '"https://cdn.jsdelivr.net/gh/projectnoonnu/%2e%2e%2f%2e%2e%2fevil/a.css"',
        '"https://example.com/a.css',
    ])("denies unsafe targets even with user permission: %s", (raw) => {
        expect(classifyCssImport(raw, ["example.com", "cdn.jsdelivr.net", "localhost"])).toEqual({ outcome: "deny" });
    });

    it.each([
        "https://fonts.googleapis.com/css2?family=Roboto",
        "https://fonts.gstatic.com/a.css",
        "https://fonts.bunny.net/css?family=inter",
        "https://use.typekit.net/a.css",
        "https://hangeul.pstatic.net/a.css",
        "https://fonts.cdnfonts.com/css/demo",
        "https://cdn.jsdelivr.net/gh/projectnoonnu/font/style.css",
        "https://fastly.jsdelivr.net/gh/projectnoonnu/font/style.css",
        "https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1/dist/style.css",
        "https://fastly.jsdelivr.net/gh/orioncactus/pretendard/dist/style.css",
        "https://cdn.jsdelivr.net/npm/pretendard@1/dist/style.css",
        "https://cdn.jsdelivr.net/gh/sun-typeface/font/style.css",
        "https://cdn.jsdelivr.net/gh/wanteddev/wanted-sans@v1/style.css",
    ])("allows a built-in font target: %s", (url) => {
        expect(classifyCssImport(`url("${url}") layer(fonts) screen`, [])).toEqual({
            outcome: "allow",
            url,
            host: new URL(url).hostname,
            source: "builtin",
        });
    });

    it.each([
        "https://evil.example/a.css",
        "https://cdn.jsdelivr.net/gh/other/evil.css",
        "https://rsms.me/inter/inter.css",
        "https://webfontworld.github.io/a.css",
        "https://p.typekit.net/a.css",
        "https://fonts.googleapis.com.evil.example/a.css",
        "https://cdn.jsdelivr.net/gh/orioncactus/pretendard-evil/a.css",
        "https://cdn.jsdelivr.net/npm/pretendardness/a.css",
        "https://fastly.jsdelivr.net/npm/pretendard/a.css",
        "https://fonts.googleapis.com:8443/a.css",
        "https://cdn.jsdelivr.net/gh/projectnoonnu/%252e%252e/evil.css",
    ])("requires exact host approval: %s", (url) => {
        const host = new URL(url).hostname;
        expect(classifyCssImport(`"${url}"`, [])).toEqual({ outcome: "prompt", url, host });
        expect(classifyCssImport(`"${url}"`, [host])).toEqual({ outcome: "allow", url, host, source: "user" });
        expect(classifyCssImport(`"${url}"`, [`sub.${host}`]).outcome).toBe("prompt");
    });
});

describe("CSS import host normalization", () => {
    it.each([
        [" Fonts.Example.COM ", "fonts.example.com"],
        ["example.com.", "example.com"],
        ["HTTPS://Fonts.Example.com/path?q=x#font", "fonts.example.com"],
        ["https://fonts.example.com/my%20font.css?family=Noto%20Sans", "fonts.example.com"],
        ["한글.example", "xn--bj0bj06e.example"],
        ["xn--bj0bj06e.example", "xn--bj0bj06e.example"],
    ])("normalizes %s", (raw, expected) => expect(normalizeCssImportHost(raw)).toBe(expected));

    it.each([
        "",
        " ",
        "http://example.com",
        "*.example.com",
        "example.com/path",
        "example.com:443",
        "https://example.com:443/a",
        "https://a@example.com",
        "127.1",
        "0x7f000001",
        "[::1]",
        "localhost",
        "a.localhost",
        "foo_bar.example",
        "-bad.example",
        "a..example",
        "a.example..",
        "a\n.example",
        "a%2eexample.com",
        `${"a".repeat(64)}.example`,
        `${"abc.".repeat(64)}com`,
    ])("rejects %s", (raw) => expect(normalizeCssImportHost(raw)).toBeNull());

    it("deduplicates normalized values, drops invalid entries, and caps grants", () => {
        expect(
            normalizeAllowedCssImportHosts([
                "EXAMPLE.com",
                "https://example.com/a",
                null,
                9,
                "http://bad.com",
                "other.example",
            ]),
        ).toEqual(["example.com", "other.example"]);
        expect(normalizeAllowedCssImportHosts("example.com")).toEqual([]);
        expect(normalizeAllowedCssImportHosts(Array.from({ length: 150 }, (_, i) => `font${i}.example`))).toHaveLength(
            MAX_ALLOWED_CSS_IMPORT_HOSTS,
        );
    });
});
