import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import css from "@adobe/css-tools";
import DOMPurify from "dompurify";
import type { Window as HappyDOMWindow } from "happy-dom";
import { applyMarkdownToNode, ParseMarkdown, trimMarkdown, trimMarkdownSharingStyles } from "../parser.svelte";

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

import {
    allowCssImportHost,
    removeCssImportHost,
    cssImportTrust,
    dismissPendingCssImportHost,
    resetCssImportTrustState,
} from "../cssImportTrust.svelte";
import { settings } from "../../storage/settingsViews.svelte";
import { openRemoteMedia } from "../remoteMedia";

beforeEach(() => {
    vi.spyOn(performance, "now").mockReturnValue(0);
    settings.ui.allowedCssImportHosts = [];
    resetCssImportTrustState();
});
afterEach(() => {
    vi.restoreAllMocks();
});

const parse = (html: string) => new DOMParser().parseFromString(html, "text/html").body;
const trimPaths = [trimMarkdown, (html: string) => trimMarkdownSharingStyles(html).html];

it("prefixes every HTML class token across literal and entity whitespace", async () => {
    const input =
        '<span class="probe\thost-a\nhost-b\fhost-c\rhost-d&#9;host-e&#10;host-f&#12;host-g&#13;host-h  hljs-keyword x-risu-kept">text</span>';
    for (const html of [...trimPaths.map((trim) => trim(input)), await ParseMarkdown(input)]) {
        expect(parse(html).querySelector("span")?.getAttribute("class")).toBe(
            "x-risu-probe x-risu-host-a x-risu-host-b x-risu-host-c x-risu-host-d x-risu-host-e x-risu-host-f x-risu-host-g x-risu-host-h hljs-keyword x-risu-kept",
        );
    }
});

/**
 * Every rendered style rule must stay scoped to the chat text container.
 * `count` is required so a run that drops the styles entirely — the regression
 * this file exists to catch — cannot satisfy the scoping check vacuously.
 */
const expectScopedStyles = (body: HTMLElement, count: number) => {
    expect(body.querySelectorAll("style").length).toBe(count);
    for (const style of body.querySelectorAll("style")) {
        for (const rule of style.textContent.split("}")) {
            const selector = rule.includes("{") ? rule.slice(0, rule.indexOf("{")).trim() : "";
            if (selector && !selector.startsWith("@")) {
                expect(selector).toContain(".chattext");
            }
        }
    }
};

describe("applyMarkdownToNode", () => {
    it("renders Markdown in a parsed document without creating elements in the live document", () => {
        const body = parse("<p>**bold**</p>");
        // Insertion would adopt a live-document span, so guard its creation instead.
        const createElement = vi.spyOn(document, "createElement").mockImplementation(() => {
            throw new Error("Markdown must not create elements in the live document");
        });
        try {
            applyMarkdownToNode(body);
        } finally {
            createElement.mockRestore();
        }

        const span = body.querySelector("p > span");
        expect(span).not.toBeNull();
        expect(span?.querySelector("strong")?.outerHTML).toBe("<strong>bold</strong>");
        expect(span?.querySelector("p")).toBeNull();
        expect(body.querySelectorAll("p")).toHaveLength(1);
    });
});

describe("sanitized links", () => {
    it("empties non-HTTP hrefs in both trim paths while keeping the link text", () => {
        const input = '<a href="mailto:someone@example.test">contact</a>';
        for (const html of [trimMarkdown(input), trimMarkdownSharingStyles(input).html]) {
            const body = parse(html);

            expect(
                [...body.querySelectorAll("a")].map((link) => [link.textContent, link.getAttribute("href")]),
            ).toEqual([["contact", ""]]);
        }
    });

    it("opens HTTP and HTTPS Markdown links in a new tab with noopener noreferrer", async () => {
        const body = parse(
            await ParseMarkdown("[HTTP](http://example.com/plain) [HTTPS](https://example.com/secure)", null),
        );

        expect(
            [...body.querySelectorAll("a")].map((link) => [
                link.getAttribute("href"),
                link.getAttribute("target"),
                link.getAttribute("rel"),
            ]),
        ).toEqual([
            ["http://example.com/plain", "_blank", "noopener noreferrer"],
            ["https://example.com/secure", "_blank", "noopener noreferrer"],
        ]);
    });

    it("replaces a card-supplied rel before or after href with noopener noreferrer", () => {
        const body = parse(
            trimMarkdown(`<a rel="opener" href="https://example.com/before">before</a>
                <a href="https://example.com/after" rel="opener">after</a>`),
        );

        expect(
            [...body.querySelectorAll("a")].map((link) => [
                link.getAttribute("href"),
                link.getAttribute("target"),
                link.getAttribute("rel"),
            ]),
        ).toEqual([
            ["https://example.com/before", "_blank", "noopener noreferrer"],
            ["https://example.com/after", "_blank", "noopener noreferrer"],
        ]);
    });

    it("opens links in a new tab whether the card's own target stands before or after href", () => {
        const body = parse(
            trimMarkdown(`<a target="_self" href="https://example.com/before">before</a>
                <a href="https://example.com/after" target="_self">after</a>`),
        );

        expect(
            [...body.querySelectorAll("a")].map((link) => [link.getAttribute("href"), link.getAttribute("target")]),
        ).toEqual([
            ["https://example.com/before", "_blank"],
            ["https://example.com/after", "_blank"],
        ]);
    });

    it("treats a link inside a drawing like any other, and leaves what the drawing's other elements name", () => {
        const input = `<svg><linearGradient id="shade" xlink:href="#light"></linearGradient>
            <a xlink:href="https://example.com/drawn"><text>HTTPS</text></a>
            <a xlink:href="//example.com/drawn"><text>no scheme</text></a></svg>`;
        for (const trim of trimPaths) {
            const body = parse(trim(input));
            expect(
                [...body.querySelectorAll("a")].map((link) => [
                    link.getAttribute("xlink:href"),
                    link.getAttribute("target"),
                    link.getAttribute("rel"),
                ]),
            ).toEqual([
                ["https://example.com/drawn", "_blank", "noopener noreferrer"],
                ["", null, null],
            ]);
            expect(body.querySelector("#shade")?.getAttribute("xlink:href")).toBe("#light");
        }
    });
});

describe("sanitized embeds", () => {
    const browserSettings = (window as unknown as HappyDOMWindow).happyDOM.settings;
    let previous: boolean;
    beforeEach(() => {
        previous = browserSettings.disableIframePageLoading;
        // The sanitizer parses iframe elements; these URL examples must stay inert.
        browserSettings.disableIframePageLoading = true;
    });
    afterEach(() => {
        browserSettings.disableIframePageLoading = previous;
    });

    /** The frames in trimmed HTML once the person agreed to load them. */
    function frames(html: string) {
        const body = parse(html);
        expect(body.querySelector("iframe")).toBeNull();
        openRemoteMedia(body, () => true);
        return [...body.querySelectorAll("iframe")].map((frame) => frame.getAttribute("src"));
    }

    it("keeps only YouTube embed iframes in both trim paths", () => {
        const input = `<iframe src="https://www.youtube.com/embed/example"></iframe>
            <iframe src="https://player.vimeo.com/video/1"></iframe>`;
        for (const trim of trimPaths) {
            expect(frames(trim(input))).toEqual(["https://www.youtube.com/embed/example"]);
        }
    });

    it("drops YouTube watch iframes while keeping embeds from the same host", () => {
        const embed = "https://www.youtube.com/embed/example";
        const input = `<iframe src="https://www.youtube.com/watch?v=example"></iframe><iframe src="${embed}"></iframe>`;
        for (const trim of trimPaths) {
            expect(frames(trim(input))).toEqual([embed]);
        }
    });
});

describe("sanitized images", () => {
    it("preserves an image's blob source in both trim paths", () => {
        const src = "blob:https://example.test/synthetic-image";
        for (const trim of trimPaths) {
            const image = parse(trim(`<img src="${src}">`)).querySelector("img");
            expect(image?.getAttribute("src")).toBe(src);
        }
    });

    describe("with hideAllImages enabled", () => {
        let previous: boolean | undefined;
        beforeEach(() => {
            previous = settings.ui.hideAllImages;
            settings.ui.hideAllImages = true;
        });
        afterEach(() => {
            settings.ui.hideAllImages = previous;
        });

        it("replaces the image source with the placeholder", () => {
            for (const trim of trimPaths) {
                const image = parse(trim('<img src="/picture.webp">')).querySelector("img");
                expect(image?.getAttribute("src")).toBe("/none.webp");
            }
        });

        it("strips srcset on images and picture sources and strips imagesrcset", () => {
            const leaked = "https://example.test/leak.png";
            const input = `<picture><source srcset="${leaked} 2x"><img src="${leaked}" srcset="${leaked} 1x"></picture>`;
            for (const trim of trimPaths) {
                const body = parse(trim(input));
                expect(body.innerHTML).not.toContain(leaked);
                expect(body.querySelector("source")?.hasAttribute("srcset")).toBe(false);
                const img = body.querySelector("img");
                expect(img?.getAttribute("src")).toBe("/none.webp");
                expect(img?.hasAttribute("srcset")).toBe(false);
            }
            const customAllowed = DOMPurify.sanitize(`<img src="${leaked}" imagesrcset="${leaked} 2x">`, {
                ADD_ATTR: ["imagesrcset"],
            });
            const img = parse(customAllowed).querySelector("img");
            expect(customAllowed).not.toContain(leaked);
            expect(img?.hasAttribute("imagesrcset")).toBe(false);
            for (const trim of trimPaths) {
                expect(trim(`<img imagesrcset="${leaked} 2x">`)).not.toContain(leaked);
            }
        });

        it("strips video poster and background attributes", () => {
            const leaked = "https://example.test/leak.png";
            const input = `<video poster="${leaked}"></video><table background="${leaked}"><tbody><tr><td background="${leaked}">cell</td></tr></tbody></table>`;
            for (const trim of trimPaths) {
                const body = parse(trim(input));
                expect(body.innerHTML).not.toContain(leaked);
                expect(body.querySelector("video")?.hasAttribute("poster")).toBe(false);
                expect(body.querySelector("table")?.hasAttribute("background")).toBe(false);
                expect(body.querySelector("td")?.hasAttribute("background")).toBe(false);
            }
        });

        it("strips href and xlink:href on SVG image and feImage while keeping SVG links and references", () => {
            const leaked = "https://example.test/leak.png";
            const input = `<svg>
                <image href="${leaked}"></image>
                <image xlink:href="${leaked}"></image>
                <feImage href="${leaked}"></feImage>
                <feImage xlink:href="${leaked}"></feImage>
                <linearGradient id="shade" xlink:href="#light"></linearGradient>
                <a xlink:href="https://example.com/drawn"><text>link</text></a>
            </svg>`;
            for (const trim of trimPaths) {
                const body = parse(trim(input));
                expect(body.innerHTML).not.toContain(leaked);
                for (const el of body.querySelectorAll("image, feImage, feimage")) {
                    expect(el.hasAttribute("href")).toBe(false);
                    expect(el.hasAttribute("xlink:href")).toBe(false);
                    expect(el.hasAttribute("target")).toBe(false);
                    expect(el.hasAttribute("rel")).toBe(false);
                }
                expect(body.querySelector("#shade")?.getAttribute("xlink:href")).toBe("#light");
                const link = body.querySelector("a");
                expect(link?.getAttribute("xlink:href")).toBe("https://example.com/drawn");
                expect(link?.getAttribute("target")).toBe("_blank");
                expect(link?.getAttribute("rel")).toBe("noopener noreferrer");
            }
        });

        it("removes background shorthand with an image URL and preserves color", () => {
            const input = `<p style="background: center / cover url('/picture.webp') no-repeat; color: red">text</p>`;
            for (const trim of trimPaths) {
                const paragraph = parse(trim(input)).querySelector("p");
                expect(paragraph?.getAttribute("style")?.trim()).toBe("color: red");
            }
        });

        it("removes entire layered backgrounds and stops at the declaration boundary", () => {
            const style =
                "/* poster */ BACKGROUND-IMAGE : linear-gradient(red, blue), URL('a;b.png');background: tan;color: red";
            for (const trim of trimPaths) {
                const paragraph = parse(trim(`<p style="${style}">text</p>`)).querySelector("p");
                expect(paragraph?.getAttribute("style")).toBe("background: tan;color: red");
            }
        });

        it("drops an unfinished image declaration without changing earlier text or color", () => {
            const keep = "content: 'background:url(icon);';color: blue;";
            for (const trim of trimPaths) {
                const paragraph = parse(trim(`<p style="${keep}background: center url(icon">text</p>`)).querySelector(
                    "p",
                );
                expect(paragraph?.getAttribute("style")).toBe(keep);
            }
        });

        it("removes image functions from any inline property and keeps local references and text", () => {
            const images = [
                'mask-image:URL("https://example.test/mask.svg")',
                "border-image:url(border.png) 30",
                "list-style-image:url(bullet.png)",
                "content:url(badge.png)",
                "cursor:url(cursor.cur), auto",
                'background-image:IMAGE-SET("one.png" 1x, "two.png" 2x)',
                "background:-webkit-image-set('one.png' 1x)",
                "--bg:url(poster.png)",
                String.raw`mask-image:u\72l(shape.svg)`,
            ].join(";");
            const keep = String.raw`filter:url(#blur);clip-path:url( "#clip" );mask:url('#mask');content:'Example \'url(icon)';color:/* url(ignored.png); */blue`;
            const input = `<p style="${`${images};${keep}`.replaceAll('"', "&quot;")}">text</p>`;
            for (const trim of trimPaths) {
                expect(parse(trim(input)).querySelector("p")?.getAttribute("style")).toBe(keep);
            }
        });

        it.each([
            ["a string that ends at its line break", 'content:"\n;background:url(https://host.example/a);x:"'],
            ["a line break before any property", '"\n;background:url(https://host.example/a)'],
            ["an escape that takes in the line break", 'content:"\\41\n";background:url(https://host.example/a);x:"'],
            ["a broken url", "url(a(b);background:url(https://host.example/a)"],
            ["a sign that not every browser takes into a name", "background:\u00d7url(https://host.example/a)"],
            ["a name in another script", "--x:\ud55curl(url(https://host.example/a))"],
            ["an opened HTML comment", "--x:<!--url(https://host.example/a)"],
            [
                "a local reference that ends early in Firefox",
                "filter:url(#a \\);background:url(https://host.example/a)",
            ],
            ["src()", 'background:src("https://host.example/a")'],
        ])("finds an image after %s", (_, style) => {
            const inline = document.createElement("p");
            inline.setAttribute("style", `${style};color:red`);
            for (const trim of trimPaths) {
                expect(trim(inline.outerHTML)).not.toContain("host.example");
                expect(trim(`<style>.probe{color:red;${style}}</style><p>kept</p>`)).not.toContain("host.example");
            }
        });

        it("keeps text that only looks like an image", () => {
            const keep = 'content:"url(a.png)\\\n url(b.png)";--a:url (c.png);--b:1url(d.png);--c:#url(e.png)';
            const inline = document.createElement("p");
            inline.setAttribute("style", keep);
            for (const trim of trimPaths) {
                expect(parse(trim(inline.outerHTML)).querySelector("p")?.getAttribute("style")).toBe(keep);
            }
        });

        it("filters style rules and keyframes when image visibility changes, including cached styles", () => {
            const sheet = `<style>
                .probe{background:url(main.png);content:'url(example.png)';filter:url(#blur);color:red}
                @media all{@supports (display:grid){@layer cards{@container (width > 10px){.probe{mask:url(mask.png);color:blue}}}}}
                @keyframes pulse{from{background-image:image-set('frame.png' 1x);opacity:0}to{opacity:1}}
                @font-face{font-family:demo;src:url(font.woff2)}
            </style><p>kept</p>`;
            const originals = ["main.png", "mask.png", "frame.png"];
            for (const trim of trimPaths) {
                settings.ui.hideAllImages = false;
                const visible = parse(trim(sheet)).querySelector("style")?.textContent;
                for (const path of originals) expect(visible).toContain(path);

                settings.ui.hideAllImages = true;
                const hidden = parse(trim(sheet)).querySelector("style")?.textContent;
                for (const path of originals) expect(hidden).not.toContain(path);
                expect(hidden).toContain(
                    ".chattext .x-risu-probe{content:'url(example.png)';filter:url(#blur);color:red;}",
                );
                expect(hidden).toContain(".chattext .x-risu-probe{color:blue;}");
                expect(hidden).toContain("@keyframes pulse{from{opacity:0;}to{opacity:1;}}");
                expect(hidden).toContain("@font-face{font-family:demo;src:url(font.woff2);}");

                settings.ui.hideAllImages = false;
                expect(parse(trim(sheet)).querySelector("style")?.textContent).toBe(visible);
            }
        });
    });
});

describe("trimMarkdown style handling", () => {
    it("scopes a child selector starting with a chattext class across two trims", () => {
        const first = trimMarkdown("<style>.chattext > .notice{color:red}</style><p>text</p>");
        const second = trimMarkdown(first);
        for (const html of [first, second]) {
            expect(parse(html).querySelector("style")?.textContent).toBe(
                ".chattext .x-risu-chattext > .x-risu-notice{color:red;}",
            );
        }
    });

    it("scopes every selector in a comma-separated list", () => {
        const html = trimMarkdown("<style>.notice, body{color:red}</style><p>text</p>");
        const css = parse(html).querySelector("style")?.textContent;
        expect(
            css
                ?.split("{")[0]
                .split(",")
                .map((selector) => selector.trim()),
        ).toEqual([".chattext .x-risu-notice", ".chattext body"]);
    });

    // css-tools and browsers end some names and blocks in different places.
    it.each([
        "@page a;button{position:fixed}",
        ".a{color:red;body:has(&) [role=region] button{position:fixed}",
        "\\{x:hover,button{position:fixed}",
        "@media all,x{b:c}button{position:fixed}}",
        "@layer x}{}@page x;button{position:fixed}",
        "~ * button{position:fixed}",
        "@page a;.chattext:not(x)~*{position:fixed}",
    ])("drops a style in which a browser finds a rule outside the message: %s", (css) => {
        expect(trimMarkdown(`<style>.b{color:red}${css}</style>`)).not.toContain("position:fixed");
    });

    it.each([
        [".a{color:red;b:hover{color:blue}", ".chattext .x-risu-a{color:red;b:hover{color:blue;}"],
        [
            '.a > b,.a ~ .b:is(:hover){content:"}{;&"}',
            '.chattext .x-risu-a > b,.chattext .x-risu-a ~ .x-risu-b:is(:hover){content:"}{;&";}',
        ],
        [
            "@media (width>1px){@supports (a:b){.a{b:c}}}",
            "@media (width>1px){@supports (a:b){.chattext .x-risu-a{b:c;}}}",
        ],
        ["@keyframes k{from{b:c}50%{b:d}}", "@keyframes k{from{b:c;}50%{b:d;}}"],
        ["@page{margin:1px}", "@page {margin:1px;}"],
    ])("keeps a style that stays inside the message: %s", (css, expected) => {
        expect(parse(trimMarkdown(`<style>${css}</style>`)).textContent).toBe(expected);
    });

    // By their name they count for the whole page. The first one would give the app another font.
    it.each([
        "@property --risu-font-family",
        "@\\70roperty --a",
        "@counter-style decimal",
        "@function --a()",
        "@scope (body)",
    ])("drops a style that hides %s from css-tools, and keeps one that shows it", (rule) => {
        const style = (css: string) => parse(trimMarkdown(`<style>.b{color:red}${css}</style>`)).textContent;
        for (const [before, after] of [
            ["@page a;", ""],
            ["@media all{@page a;", "}"],
            ['.a{--x:"\n;', '"}'],
        ]) {
            expect(style(`${before}${rule}{initial-value:x}${after}`)).toBe("");
        }
        expect(style(`${rule}{initial-value:x}`)).toMatch(/^\.chattext \.x-risu-b\{color:red;\}\.chattext @/);
    });

    // A font counts for the whole page, so it could draw other words into the app's buttons and dialogs.
    describe("fonts under a name that the app's own text uses", () => {
        const face = (family: string) => `@font-face{font-family:${family};src:url(data:font/ttf;base64,AA)}`;
        const kept = (css: string) => parse(trimMarkdown(`<style>.a{color:red}${css}</style>`)).textContent;
        const root = document.documentElement;
        const use = (fonts: string) => root.style.setProperty("--risu-font-family", fonts);
        beforeEach(() => use('Arial, "Times New Roman", My  Font'));
        afterEach(() => use(""));

        it.each([
            face("Arial"),
            face('"ARIAL"'),
            face("Times   New Roman"),
            face('"Time\u017f New Roman"'),
            face("\\4dy Font"),
            // WebKit (Safari) looks for generic fonts among those of the page first, some under a name of its own.
            face("'system-ui'"),
            face("'sans-serif'"),
            face("-webkit-sans-serif"),
            face("'-WebKit-Sans-Serif'"),
            `@media all{${face("Arial")}}`,
            `@page a;${face("Arial")}`,
            "@font-face{src:a(});font-family:Arial}",
            // A browser ends a string at the line break, and with it finds no end of the rule, or an earlier one.
            '@font-face{font-family:Arial;x:"\n"}',
            '@font-face{x:"\n;font-family:Arial}"}',
            // For css-tools the rule ends inside the brackets, and the rest of it is the name of the next at-rule.
            "@media all{@font-face{x:[}@media ];font-family:Arial}@media all{.z{c:d}}}",
            "@media all{@media all{@font-face{x:({)}@media });font-family:Arial}@media all{.z{c:d}}}}",
        ])("drops %s", (css) => {
            expect(kept(css)?.toLowerCase()).not.toContain("font-family");
            expect(kept(css)).toContain(".chattext .x-risu-a{color:red;}");
        });

        it("keeps other fonts, and what a card says about its own text", () => {
            const css = `${face("Mine;font-family:Arial")}${face('"Arial Black"')}${face("'My Font 2'")}.b{font-family:Arial}`;
            expect(kept(css)?.match(/font-family:[^;]*/g)).toEqual([
                "font-family:Mine",
                'font-family:"Arial Black"',
                "font-family:'My Font 2'",
                "font-family:Arial",
            ]);
        });

        it("goes by the font that the app uses now, and by Arial without a setting", () => {
            use("Verdana");
            expect(kept(face("Arial"))).toContain("font-family:Arial");
            expect(kept(face("Verdana"))).not.toContain("font-family");
            use("");
            expect(kept(face("Arial"))).not.toContain("font-family");
        });
    });

    it("keeps risu-form and its inputs while stripping submit handlers and javascript actions", () => {
        const body = parse(
            trimMarkdown(`<form risu-form="survey" onsubmit="alert(1)" action="javascript:alert(2)">
                <input name="answer" value="yes"><input name="choices" value="">
            </form>`),
        );
        const form = body.querySelector("form");
        expect(form).not.toBeNull();
        expect(form!.getAttribute("risu-form")).toBe("survey");
        expect([...form!.querySelectorAll("input")].map((input) => [input.name, input.value])).toEqual([
            ["answer", "yes"],
            ["choices", ""],
        ]);
        expect(form!.hasAttribute("onsubmit")).toBe(false);
        expect(form!.hasAttribute("action")).toBe(false);
    });

    it("decodes <style> into a scoped style tag", async () => {
        const out = await ParseMarkdown(
            '<style>.mybox { color: red; }</style><div class="mybox">hello</div>',
            null,
            "back",
        );
        expect(out).toContain("<style>.chattext .x-risu-mybox{color:red;}</style>");
        expect(out).toContain('<div class="x-risu-mybox">hello</div>');
    });

    it("keeps styles whose CSS contains an svg data uri", async () => {
        const input = `<style>.bg { background-image: url("data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'><circle r='4'/></svg>"); }</style><div class="bg">x</div>`;
        const out = await ParseMarkdown(input, null, "back");
        expect(out).toContain("<style>");
        expect(out).toContain("data:image/svg+xml");
    });

    it("keeps styles whose CSS contains markup-like text", async () => {
        const input = `<style>p::after { content: "<hi>"; }</style><p>x</p>
<style>@media (max-width: 600px){ .box { display:none; } }</style>`;
        const out = await ParseMarkdown(input, null, "back");
        expect(out.match(/<style>/g)?.length).toBe(2);
        expect(out).toContain('content:"<hi>"');
        expect(out).toContain("@media (max-width: 600px)");
    });

    it("does not rewrite closing tags other than style", async () => {
        const input = `<style>p::after { content: "</div>"; }</style>`;
        const out = await ParseMarkdown(input, null, "back");
        expect(out).toContain('content:"</div>"');
    });

    // a literal </style> ends the style element, so the trailing markup is
    // authored content and only has to come out sanitized and unstyled
    it("sanitizes markup after a literal closing style tag", async () => {
        const input = `<style>p::after { content: "</style><img src=x onerror=alert(1)>"; }</style>`;
        const body = parse(await ParseMarkdown(input, null, "back"));
        expect(body.querySelector("img")?.hasAttribute("onerror")).toBe(false);
        // encodeStyle stops at the literal </style>, so the remaining CSS no
        // longer parses and no style survives
        expectScopedStyles(body, 0);
    });

    it("sanitizes markup smuggled through risu-style hex", async () => {
        const hex = Buffer.from('.a{content:"</style><img src=x onerror=alert(1)>";}').toString("hex");
        const body = parse(await ParseMarkdown(`<risu-style>${hex}</risu-style>`, null, "back"));
        expect(body.querySelector("img")).toBeNull();
        expectScopedStyles(body, 1);
    });

    it("sanitizes markup revealed by a CSS parse error", async () => {
        const hex = Buffer.from("<img src=x onerror=alert(1)>").toString("hex");
        const body = parse(await ParseMarkdown(`<risu-style>${hex}</risu-style>`, null, "back"));
        expect(body.querySelector("img")).toBeNull();
    });

    it("does not restore styles nested in a risu-style tag inside CSS", async () => {
        const hex = (s: string) => Buffer.from(s).toString("hex");
        const inner = hex("body{display:none}");
        const outer = hex(`p::after{content:"</style><risu-style>${inner}</risu-style>";}`);
        for (const mode of ["normal", "back"] as const) {
            const body = parse(await ParseMarkdown(`<risu-style>${outer}</risu-style>`, null, mode));
            // the inner tag stays inert text inside the outer rule's content string
            expectScopedStyles(body, 1);
            expect(body.querySelector("risu-style")).toBeNull();
        }
    });

    it("decodes an attributed risu-style element and retains its sanitized class", async () => {
        const hex = Buffer.from(".mybox { color: red; }").toString("hex");
        const out = await ParseMarkdown(`<risu-style class="z">${hex}</risu-style>`, null, "back");
        expect(out).toContain('<style class="x-risu-z">.chattext .x-risu-mybox{color:red;}</style>');
        expect(out).not.toContain("risu-style");
    });

    it("does not restore a style that only exists in an attribute value", async () => {
        const input = `<div title='<style>a::after{content:"><img src=x onerror=alert(1)>"}</style>'>x</div>`;
        for (const mode of ["normal", "back"] as const) {
            const body = parse(await ParseMarkdown(input, null, mode));
            expect(body.querySelector("img")).toBeNull();
            expect(body.querySelector("style")).toBeNull();
        }
    });

    it("does not let attribute-context CSS attach an event handler", async () => {
        const input = `<div title='<style>a::after{content:"" onmouseover="alert(1)"}</style>'>x</div>`;
        for (const mode of ["normal", "back"] as const) {
            const body = parse(await ParseMarkdown(input, null, mode));
            expect(body.querySelector("[onmouseover]")).toBeNull();
        }
    });
});

// Exercise both public trim boundaries; shared sheets and inline sheets must obey the same scope.
describe.each([
    ["trimMarkdown", (html: string) => trimMarkdown(html)],
    [
        "trimMarkdownSharingStyles",
        (html: string) => {
            const result = trimMarkdownSharingStyles(html);
            return result.styles.length ? result.styles.map((style) => style.css).join("") : result.html;
        },
    ],
] as const)("%s style boundaries", (_name, trim) => {
    it.each([
        '@import "unfinished',
        "@media all {@namespace 'unfinished}",
        '/* encoding */ @charset "unfinished',
        '@layer fonts @import "unfinished',
        String.raw`@IMPORT "unfinished\\";`,
        String.raw`@CharSet "unfinished\\";`,
        String.raw`@NAMESPACE svg "unfinished\\";`,
    ])("rejects an unfinished statement string before CSS parsing: %s", (sheet) => {
        const parseSheet = vi.spyOn(css, "parse");
        const result = trim(`<style>${sheet}</style><p>kept</p>`);
        expect(parseSheet).not.toHaveBeenCalled();
        expect(result).not.toContain("<style");
        expect(result).toContain("<p>kept</p>");
    });

    it("preserves complete statements with quoted semicolons and escaped quotes", () => {
        const sheet = String.raw`@charset "UTF-8";@import "https://fonts.googleapis.com/css2?family=Roboto:wght@400;700";@namespace svg "urn:example:\"svg";`;
        expect(trim(`<style>${sheet}.probe{color:red}</style>`)).toContain(
            `${sheet}.chattext .x-risu-probe{color:red;}`,
        );
    });

    it.each([
        '.help::after{content:"Try this; @import";}',
        '/* example; @charset " */.help::after{content:"Try this; @import";}',
    ])("leaves literal at-rule names in strings and comments alone: %s", (sheet) => {
        expect(trim(`<style>${sheet}</style>`)).toContain(
            '.chattext .x-risu-help::after{content:"Try this; @import";}',
        );
    });

    it.each([
        '"data:text/css,body"',
        'url("data:text/css,body")',
        "url(DATA:text/css,body)",
        String.raw`"\64 ata:text/css,body"`,
        '"http://evil.example/a.css"',
    ])("removes unsafe imports completely: %s", (target) => {
        const result = trim(`<style>@import ${target};.probe{color:red}</style><p>x</p>`);
        expect(result).not.toContain("@import");
        expect(result).toContain(".chattext .x-risu-probe{color:red;}");
        expect(cssImportTrust.pendingCssImportHosts).toEqual([]);
    });

    it.each([
        "https://fonts.googleapis.com/css2?family=Roboto",
        "https://cdn.jsdelivr.net/gh/projectnoonnu/font/style.css",
    ])("preserves built-in imports: %s", (url) => {
        expect(trim(`<style>@import url("${url}");</style>`)).toContain(`@import url("${url}");`);
        expect(cssImportTrust.pendingCssImportHosts).toEqual([]);
    });

    it("invalidates cached CSS when a host is allowed, removed, or replaced directly in settings", () => {
        const source = '<style>@import "https://evil.example/a.css"; .probe{color:red}</style>';
        expect(trim(source)).not.toContain("@import");
        expect(cssImportTrust.pendingCssImportHosts).toEqual([
            { host: "evil.example", sampleUrl: "https://evil.example/a.css" },
        ]);
        allowCssImportHost("evil.example");
        expect(settings.ui.allowedCssImportHosts).toEqual(["evil.example"]);
        expect(cssImportTrust.pendingCssImportHosts).toEqual([]);
        expect(trim(source)).toContain('@import "https://evil.example/a.css";');
        removeCssImportHost("evil.example");
        expect(trim(source)).not.toContain("@import");
        settings.ui.allowedCssImportHosts = ["evil.example"];
        expect(trim(source)).toContain('@import "https://evil.example/a.css";');
        settings.ui.allowedCssImportHosts = [];
        expect(trim(source)).not.toContain("@import");
    });

    it("replays cached blocked hosts after clearing session prompts and respects dismissal", () => {
        const source = '<style>@import "https://cached.example/a.css";</style>';
        settings.ui.allowedCssImportHosts = ["approved.example"];
        trim(source);
        const parseSheet = vi.spyOn(css, "parse");
        const version = cssImportTrust.cssImportPolicyVersion;
        dismissPendingCssImportHost("cached.example");
        expect(trim(source)).not.toContain("@import");
        expect(cssImportTrust.pendingCssImportHosts).toEqual([]);
        resetCssImportTrustState();
        trim(source);
        expect(parseSheet).not.toHaveBeenCalled();
        expect(settings.ui.allowedCssImportHosts).toEqual(["approved.example"]);
        expect(cssImportTrust.cssImportPolicyVersion).toBe(version);
        expect(cssImportTrust.pendingCssImportHosts.map(({ host }) => host)).toEqual(["cached.example"]);
    });

    it.each(["@media all", "@supports (display:grid)", "@layer fonts"])("filters nested imports inside %s", (group) => {
        const result = trim(`<style>${group}{@import "https://nested.example/a.css";.probe{color:red}}</style>`);
        expect(result).not.toContain("@import");
        expect(result).toContain(".chattext .x-risu-probe{color:red;}");
        expect(cssImportTrust.pendingCssImportHosts.map(({ host }) => host)).toEqual(["nested.example"]);
    });

    it.each(["style", "STYLE"])("scopes %s with attributes after Markdown parsing", async (tag) => {
        const md = await ParseMarkdown(
            `<${tag} media="all" onload="bad()">body{display:none}.probe{color:red}</${tag}><p>x</p>`,
            null,
            "notrim",
        );
        expect(trim(md)).toContain(".chattext body{display:none;}.chattext .x-risu-probe{color:red;}");
        // Check attributes on both the real inline sheet and the shared placeholder separately.
        const html = _name === "trimMarkdown" ? trimMarkdown(md) : trimMarkdownSharingStyles(md).html;
        const style = parse(html).querySelector("style");
        expect(style?.getAttribute("media")).toBe("all");
        expect(style?.hasAttribute("onload")).toBe(false);
    });

    it("preserves markup-like CSS in an attributed uppercase style with a quoted greater-than sign", async () => {
        const md = await ParseMarkdown(
            `<STYLE media="screen and (width > 1px)" type="text/css">.probe::after{content:"<b>"}</STYLE><p>x</p>`,
            null,
            "notrim",
        );
        expect(trim(md)).toContain('.chattext .x-risu-probe::after{content:"<b>";}');
    });

    it("scopes a raw slash-spelled style that bypasses the encoder", () => {
        expect(trim('<style/media="all">body{display:none}.probe{color:red}</style><p>x</p>')).toContain(
            ".chattext body{display:none;}.chattext .x-risu-probe{color:red;}",
        );
    });

    it("scopes a raw style in template contents", () => {
        const html = trim("<div><template><style>body{display:none}</style></template></div>");
        const template = parse(html).querySelector("template");
        expect(template?.content.querySelector("style")?.textContent).toBe(".chattext body{display:none;}");
    });

    it("keeps selectors unchanged when already trimmed HTML is trimmed again", async () => {
        const md = await ParseMarkdown('<style>.probe{color:red}</style><p class="probe">x</p>', null, "notrim");
        const first = trimMarkdown(md);
        expect(trim(first)).toContain(".chattext .x-risu-probe{color:red;}");
        expect(trim(first)).not.toMatch(/x-risu-chattext|x-risu-x-risu-|\.chattext \.chattext/);
    });

    it.each([false, true])("uses the CSS error fallback for raw invalid CSS with returnCSSError=%s", (showError) => {
        const previous = settings.ui.returnCSSError;
        try {
            settings.ui.returnCSSError = showError;
            const html = trim("<style>.broken{color:red;</style><p>kept</p>");
            const root = parse(html);
            expect(root.querySelector("style, risu-style")).toBeNull();
            expect(root.querySelector("p")?.textContent).toBe("kept");
            if (showError) expect(root.textContent).toMatch(/^CSS ERROR: .+kept$/);
            else expect(root.textContent).toBe("kept");
        } finally {
            settings.ui.returnCSSError = previous;
        }
    });

    it.each([
        ["layer", "@layer a{", "}"],
        ["starting-style", "@starting-style{", "}"],
        ["media", "@media all{", "}"],
        ["supports", "@supports (display:grid){", "}"],
        ["document", "@document url-prefix(){", "}"],
        ["host", "@host{", "}"],
        ["container", "@container (width > 1px){", "}"],
        ["nested grouping rules", "@layer a{@starting-style{@media all{", "}}}"],
    ])("scopes inner selectors in %s", async (_kind, open, close) => {
        const md = await ParseMarkdown(
            `<style>${open}body{display:none}.p{opacity:0}${close}</style><p>x</p>`,
            null,
            "notrim",
        );
        expect(trim(md)).toContain(`${open}.chattext body{display:none;}.chattext .x-risu-p{opacity:0;}${close}`);
    });

    it("preserves statement layers, keyframes and font-face declarations", async () => {
        const sheet =
            "@layer a, b;@keyframes spin{from{opacity:0;}to{opacity:1;}}@font-face{font-family:demo;src:url(x.woff);}";
        const md = await ParseMarkdown(`<style>${sheet}</style><p>x</p>`, null, "notrim");
        expect(trim(md)).toContain(`<style>${sheet}</style>`);
    });
});

describe("foreign-namespace style restoration", () => {
    it("preserves SVG and MathML style namespaces while keeping sibling HTML styles in the HTML namespace", () => {
        const svgNs = "http://www.w3.org/2000/svg";
        const mathNs = "http://www.w3.org/1998/Math/MathML";
        const htmlNs = "http://www.w3.org/1999/xhtml";

        const doc = new DOMParser().parseFromString("", "text/html");
        const body = doc.createElement("body");

        const svg = doc.createElementNS(svgNs, "svg");
        const svgStyle = doc.createElementNS(svgNs, "style");
        svgStyle.setAttribute("type", "text/css");
        svgStyle.textContent = "a{x:<img src=x onerror=alert(1)>}";
        svg.appendChild(svgStyle);

        const math = doc.createElementNS(mathNs, "math");
        const mathStyle = doc.createElementNS(mathNs, "style");
        mathStyle.textContent = "a{color:red}";
        math.appendChild(mathStyle);

        const htmlStyle = doc.createElement("style");
        htmlStyle.textContent = ".plain{color:blue}";

        body.append(svg, math, htmlStyle);
        vi.spyOn(DOMPurify, "sanitize").mockReturnValueOnce(body as never);

        trimMarkdown("<svg><style>a{x:&lt;img src=x onerror=alert(1)&gt;}</style></svg>");

        const restoredSvgStyle = body.querySelector("svg style");
        expect(restoredSvgStyle).not.toBeNull();
        expect(restoredSvgStyle!.namespaceURI).toBe(svgNs);
        expect(restoredSvgStyle!.getAttribute("type")).toBe("text/css");
        expect(restoredSvgStyle!.textContent).toBe(".chattext a{x:<img src=x onerror=alert(1)>;}");

        const restoredMathStyle = body.querySelector("math style");
        expect(restoredMathStyle).not.toBeNull();
        expect(restoredMathStyle!.namespaceURI).toBe(mathNs);
        expect(restoredMathStyle!.textContent).toBe(".chattext a{color:red;}");

        const restoredHtmlStyle = body.querySelector("body > style");
        expect(restoredHtmlStyle).not.toBeNull();
        expect(restoredHtmlStyle!.namespaceURI).toBe(htmlNs);
        expect(restoredHtmlStyle!.textContent).toBe(".chattext .x-risu-plain{color:blue;}");
    });
});
