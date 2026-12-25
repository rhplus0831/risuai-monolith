import type { Window as HappyDOMWindow } from "happy-dom";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ParseMarkdown, trimMarkdownSharingStyles } from "../parser.svelte";
import {
    closeRemoteMedia,
    openRemoteCss,
    openRemoteMedia,
    type RemoteAddress,
    remoteCssAddresses,
    withoutClosedMedia,
} from "../remoteMedia";
import { guiHtmlStyles } from "../safeHtml";

vi.mock(import("../../globalApi.svelte"), async () =>
    (await import("../../tests/globalApiMock")).createGlobalApiMock({ getFileSrc: () => Promise.resolve("") }),
);
// `stores.svelte` runs module effects over the selection and the chat; nothing under test reads it.
vi.mock(import("../../stores.svelte"), async () => (await import("src/ts/tests/storesMock")).createStoresMock({}));

// Every way a card's content makes a browser request a file from another server. The text `leak` stands for the
// persona that a macro filled into the address; nothing may request it before the person agreed to `far.example`.
const far = "https://far.example/leak";

const browserSettings = (window as unknown as HappyDOMWindow).happyDOM.settings;
beforeAll(() => void (browserSettings.disableIframePageLoading = true));
afterAll(() => void (browserSettings.disableIframePageLoading = false));

/** A style that uses a filter of an SVG document, as text or as base64. */
const filter = (inside: string, encode: (svg: string) => string = (svg) => `,${encodeURIComponent(svg)}`) =>
    `<p style="filter:url(&quot;data:image/svg+xml${encode(`<svg xmlns="http://www.w3.org/2000/svg"><filter id="f">${inside}</filter></svg>`)}#f&quot;)">x</p>`;
const base64 = (svg: string) => `;charset=utf-8;base64,${btoa(svg)}`;

/** Content that holds one address of `far.example`, by what it is. */
const ways: Record<string, string> = {
    "an image": `<img src="${far}">`,
    "an image button": `<input type="image" src="${far}">`,
    "candidates of an image": `<img srcset="/own.webp 1x, ${far} 2x">`,
    "a candidate after one without a size": `<img srcset="/own.webp,, ${far},/other.webp 2x">`,
    "a candidate after a size with a comma": `<img srcset="/own.webp calc(1,2)x,${far}">`,
    "a picture's source": `<picture><source srcset="${far}" type="image/webp"><img src="/own.webp"></picture>`,
    "a sound": `<audio autoplay src="${far}"></audio>`,
    "a sound's source": `<audio autoplay><source src="${far}"></audio>`,
    "a video": `<video src="${far}"></video>`,
    "a video's poster": `<video poster="${far}"></video>`,
    "a video's captions": `<video><track default src="${far}"></video>`,
    "a table's background": `<table background="${far}"><tbody><tr><td>x</td></tr></tbody></table>`,
    "a cell's background": `<table><tbody><tr><td background="${far}">x</td></tr></tbody></table>`,
    "a YouTube frame": `<iframe src="https://www.youtube.com/embed/leak"></iframe>`,
    "the style of a YouTube frame": `<iframe src="https://www.youtube.com/embed/x" style="background:url(${far})"></iframe>`,
    "candidates on a YouTube frame": `<iframe src="https://www.youtube.com/embed/x" srcset="${far}"></iframe>`,
    "a template": `<template><img src="${far}"></template>`,
    "an SVG image": `<svg><image href="${far}"></image></svg>`,
    "an SVG image with the old attribute": `<svg><image xlink:href="${far}"></image></svg>`,
    "an SVG filter image": `<svg><filter id="a"><feImage href="${far}"></feImage></filter></svg>`,
    "an SVG pattern": `<svg><pattern xlink:href="${far}#p"></pattern></svg>`,
    "an SVG motion path": `<svg><animateMotion><mpath href="${far}#p"></mpath></animateMotion></svg>`,
    "an SVG fill": `<svg><rect fill="url(${far}#g)"></rect></svg>`,
    "an SVG mask": `<svg><rect mask="url('${far}#m')"></rect></svg>`,
    "an SVG style": `<svg><rect style="filter:url(${far}#f)"></rect></svg>`,
    "a style attribute": `<p style="color:red;background:url(${far})">x</p>`,
    "a style attribute with quotes": `<p style="background-image:url('${far}')">x</p>`,
    "a style attribute with candidates": `<p style="background:image-set('${far}' 1x)">x</p>`,
    "a style attribute with old candidates": `<p style="background:-webkit-image-set(url(${far}) 1x)">x</p>`,
    "a style attribute with src()": `<p style="background:src('${far}')">x</p>`,
    "a style attribute with a custom property": `<p style="--x:url(${far})">x</p>`,
    "a style attribute after a broken string": `<p style="content:&quot;&#10;;background:url(${far});x:&quot;">x</p>`,
    "a style sheet": `<style>.a{background:url(${far})}</style>`,
    "a style sheet's font": `<style>@font-face{font-family:x;src:local("x"),url("${far}") format("woff2")}</style>`,
    "a style sheet's property": `<style>@property --x{syntax:"<image>";inherits:false;initial-value:url(${far})}</style>`,
    "a style sheet's counter": `<style>@counter-style x{system:cyclic;symbols:url(${far})}</style>`,
    "a style sheet's nested rule": `<style>@media all{@supports (color:red){.a{&:hover{cursor:url(${far}),auto}}}}</style>`,
    "a style sheet's import": `<style>@import "${far}";</style>`,
    "a style sheet's import in escapes": `<style>@\\69mport url(${far});</style>`,
    "a style sheet inside an import": `<style>@import "data:text/css,@import%20%22${far}%22";</style>`,
    "a style sheet inside an import in escapes": `<style>@\\69mport "data:text/css,@import%20%22${far}%22";</style>`,
    "a name in escapes": `<p style="background:u\\72l(${far})">x</p>`,
    "an address in escapes": `<p style="background:url(\\68ttps\\3a //far.example/leak)">x</p>`,
    "an address with escaped spaces": `<p style="background:url( https://far.example/my\\ leak\\ \\(1\\).png )">x</p>`,
    "a string across lines": `<style>.a{background:url("https://far.ex\\\nample/leak")}</style>`,
    "no scheme": `<img src="//far.example/leak">`,
    "no slashes": `<img src="https:far.example/leak">`,
    "a server that only a file elsewhere reads": `<img src="http:far.example/leak">`,
    "a server behind one slash that only a file elsewhere reads": `<img src=" ht&#10;tp:\\far.example/leak">`,
    backslashes: `<img src="/\\far.example/leak">`,
    "a scheme across lines": `<img src="ht&#10;tps://far.example/leak">`,
    "space before the scheme": `<img src=" &#1;https://far.example/leak">`,
    "capitals and a final dot": `<img src="HTTPS://FAR.example./leak">`,
    "a sign-in part": `<img src="https://localhost:3000@far.example/leak">`,
    "a playlist by its type": `<audio src="data:application/vnd.apple.mpegurl,${far}"></audio>`,
    "a playlist by its text": `<video src="data:video/mp4;base64,${btoa(`#EXTM3U\n${far}`)}"></video>`,
    "a document used for a part of it": filter(`<feImage href="${far}"/>`),
    "a document whose type goes across lines": filter(`<feImage href="${far}"/>`).replace("/svg", "/&#9;svg"),
    "a document in base64": filter(`<feImage href="${far}"/>`, base64),
    "a document in base64 for web addresses": filter(`<feImage href="${far}"/><!--????-->`, (svg) =>
        base64(svg).replace(/[^,]*$/, (body) => body.replaceAll("+", "-").replaceAll("/", "_")),
    ),
    "a document with a reference": filter(`<feImage href="&#104;ttps://far.example/leak"/>`),
    "a document with an escape": filter(`<feImage style="mask:url(\\68ttps://far.example/leak)"/>`),
    "a document with a cut address": filter(`<style>a{fill:url(ht<!---->tps://far.example/leak)}</style>`),
    "a document in another encoding": filter(`<feImage href="h\x1b(Bttps://far.example/leak"/>`),
    "a document inside a document": filter(`<g filter="url(data:text/xml;base64,${btoa(far)}#f)"/>`),
};

const relayed = {
    "the Realm relay": `<img src="/hub-proxy/leak">`,
    "the Realm relay in escapes": `<img src="/%68ub-proxy/leak">`,
    "the Realm relay behind a folder": `<img src="/api/..%2fhub-proxy/leak">`,
    "the Realm relay in a style": `<p style="background:url(/hub-proxy/leak)">x</p>`,
};

/** What the sanitizer keeps out of the page before anything is closed. */
const dropped = {
    "a plugin object": `<object data="${far}"></object>`,
    "an embedded plugin": `<embed src="${far}">`,
    "a linked style sheet": `<link rel="stylesheet" href="${far}">`,
    "a preloaded image": `<link rel="preload" as="image" imagesrcset="${far}">`,
    "a name to look up": `<link rel="dns-prefetch" href="//leak.far.example">`,
    "a redirect": `<meta http-equiv="refresh" content="0;url=${far}">`,
    "another base address": `<base href="${far}"><img src="a.png">`,
    "a script": `<script src="${far}"></script>`,
    "a page's background": `<body background="${far}">x</body>`,
    "a frame": `<iframe src="${far}"></iframe>`,
    "a frame's own document": `<iframe src="https://www.youtube.com/embed/x" srcdoc="<img src='${far}'>"></iframe>`,
    "a link's report": `<a href="https://ok.example/" ping="${far}">x</a>`,
    "a button's target": `<button formaction="${far}">x</button>`,
    "an SVG copy": `<svg><use href="${far}#x"></use></svg>`,
    "an SVG animation": `<svg><image><set attributeName="href" to="${far}"></set></image></svg>`,
    "HTML inside an SVG": `<svg><foreignObject><img src="${far}"></foreignObject></svg>`,
    "an SVG base address": `<svg xml:base="${far}/"><image href="a.png"></image></svg>`,
};

const parse = (html: string) => new DOMParser().parseFromString(html, "text/html").body;
const none = () => false;
const only = (server: string) => (address: RemoteAddress) => address.server === server && !address.imported;

function close(html: string, mayLoad: (address: RemoteAddress) => boolean = none) {
    const body = parse(html);
    closeRemoteMedia(body, mayLoad);
    return body.innerHTML;
}

/** The addresses a browser would request for `root`, read without the code under test. */
function requested(root: ParentNode): string[] {
    const found: string[] = [];
    for (const element of root.querySelectorAll("*")) {
        if (element instanceof HTMLTemplateElement) found.push(...requested(element.content));
        if (element.localName === "style") found.push(element.textContent ?? "");
        for (const { value } of element.attributes) found.push(value);
    }
    // A stand-in holds the address as hex digits, which no browser reads.
    return found.map((text) => text.replaceAll(/data:image\/svg\+xml;held[^"\s]*/g, "").replaceAll(/\\\n/g, ""));
}

function insert(html: string) {
    document.body.innerHTML = html;
    return document.body;
}

describe("closed content", () => {
    it.each(Object.entries({ ...ways, ...relayed }))("holds back %s", (_, html) => {
        const closed = close(html);
        expect(closed).toContain("data:image/svg+xml;held");
        for (const root of [parse(closed), insert(closed)]) {
            for (const text of requested(root)) expect(text).not.toMatch(/leak|far|hub-proxy/i);
            expect(root.querySelector("iframe")).toBeNull();
        }
        // Closing again changes nothing: content can pass here twice.
        expect(close(closed)).toBe(closed);
    });

    it.each([
        ["own files", `<img src="/api/asset/6162"><img src="/sw/img/6162"><img src="picture.webp"><img src="">`],
        [
            "loaded files",
            `<img src="blob:http://localhost:3000/3c8e"><video src="blob:http://localhost:3000/3c8f"></video>`,
        ],
        [
            "files inside the card",
            `<img src="data:image/png;base64,iVBORw0KGgo="><audio src="data:audio/mpeg;base64,SUQz"></audio>`,
        ],
        [
            "a picture that names an address",
            `<img src="data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg"><!-- https://icons.example --></svg>`)}">`,
        ],
        [
            "a document used for a part of it",
            filter(`<style>a{fill:red}</style><feImage href="data:image/png;base64,iVBORw0KGgo="/>`) +
                filter("", base64),
        ],
        [
            "parts of the page",
            `<svg><rect fill="url(#g)" mask="url('#m')"></rect><text><textPath href="#p">x</textPath></text></svg>`,
        ],
        ["links", `<a href="${far}">x</a><svg><a href="${far}"><text>x</text></a></svg>`],
        ["text", `<p title="${far}" style="content:'url(${far})';font-family:'x'">background: url(${far})</p>`],
        [
            "a style sheet",
            `<style>@namespace svg url(http://www.w3.org/2000/svg);.a{background:url( "/own.webp" )}</style>`,
        ],
        ["a style with a variable", `<p style="background:url(/own.webp) var(--x);width:calc(1px + 2px)">x</p>`],
        ["candidates without an address", `<img srcset=" , ,,"><img srcset="/own.webp 1x, picture.webp, 2x">`],
    ])("keeps %s as they are", (_, html) => {
        const before = parse(html).innerHTML;
        expect(close(html)).toBe(before);
    });

    // A browser skips a declaration with such an address and keeps the one before it, so no stand-in may count there.
    it.each([
        ["a space", "url(https://far.example/my leak.png)", "url(? ?)"],
        ["a quote", "url(https://far.example/leak's.png)", "url(? ?)"],
        ["a bracket", "url(https://far.example/leak(1.png)", "url(? ?)"],
        ["a control character", "url(\u001fhttps://far.example/leak)", "url(? ?)"],
        ["an escaped line break", "url(https://far.example/leak\\\n)", "url(? ?)"],
        ["a string cut by a line break", "url('https://far.example/leak\n)", 'url("\n\n)'],
    ])("leaves an address invalid that no browser accepts: %s", (_, address, expected) => {
        const closed = close(`<p style="color:red;background:#222;background:${address}">x</p>`);
        expect(parse(closed).querySelector("p")!.getAttribute("style")).toBe(
            `color:red;background:#222;background:${expected}`,
        );
    });

    it("holds back a style sheet inside an SVG", () => {
        // The simulated page's HTML parser drops this element, a browser does not.
        const body = parse(`<svg></svg>`);
        const style = document.implementation
            .createHTMLDocument()
            .createElementNS("http://www.w3.org/2000/svg", "style");
        style.textContent = `.a{fill:url(${far}#g)}`;
        body.firstElementChild!.append(style);
        closeRemoteMedia(body, none);
        expect(style.textContent).toMatch(/^\.a\{fill:url\("data:image\/svg\+xml;held=[\da-f]+,"\)\}$/);

        // A browser skips the text of an element inside, so it must not stay there to split a name.
        const inside = style.ownerDocument.createElementNS(style.namespaceURI, "g");
        inside.textContent = "x";
        style.replaceChildren(".a{fill:u", inside, `rl(${far}#g)}`);
        closeRemoteMedia(body, none);
        expect([style.childElementCount, style.textContent]).toEqual([0, `.a{fill:uxrl(${far}#g)}`]);
    });

    it("keeps what the caller lets through, and tells it an import from other files", () => {
        const html = `<style>@import "https://fonts.example/a.css";.a{background:url(https://fonts.example/a.png)}</style>`;
        expect(close(html, ({ server }) => server === "fonts.example")).toBe(html);
        const closed = close(html, only("fonts.example"));
        expect(closed).toContain("url(https://fonts.example/a.png)");
        expect(closed).not.toContain("a.css");
    });

    it("shows the server's name where a picture goes, and nothing behind text", () => {
        const picture = parse(close(`<img src="https://pics.example:8080/a?b=1">`)).querySelector("img")!;
        const drawing = decodeURIComponent(picture.getAttribute("src")!.split(",").slice(1).join(","));
        expect(new DOMParser().parseFromString(drawing, "image/svg+xml").documentElement.textContent).toBe(
            "pics.example:8080",
        );
        expect(close(`<p style="background:url(${far})">x</p>`)).toMatch(/held=[\da-f]+,&quot;\)/);
    });

    it("never lets a browser fill an address into an image function", () => {
        for (const value of ["var(--x)", "attr(title)", "--mine()", "env(x, 'https://far.example/leak')"]) {
            const closed = close(`<p style="--x:'${far}';background:image-set(${value} 1x),url(/own.webp)">x</p>`);
            expect(closed).not.toContain("image-set");
            expect(closed).toContain("url(/own.webp)");
        }
    });
});

describe("the servers in CSS that goes into the page as it is", () => {
    const found = (css: string) =>
        remoteCssAddresses(css).map((address) => (typeof address === "string" ? address : address.server));

    it.each([
        `.a{background:url(${far})}`,
        `.a{background:U\\72L('${far}')}`,
        `.a{background:image-set("${far}" 1x)}`,
        ".a{--x:url(//far.example/leak)}",
        `@import "${far}";`,
        "@import url(\\68ttps\\3a //far.example./leak) screen;",
        `.a{background:url(https://far.example/leak`,
    ])("names the server of %s", (css) => {
        expect(found(css)).toEqual(["far.example"]);
    });

    it.each([
        ".a{color:red;background:url(/api/asset/a.png) url('b.webp') url(#c) url(blob:x)}",
        `.a{background:url("data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'><image href='${far}'/></svg>")}`,
        `.a{filter:url("data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'><filter id='f'/></svg>#f")}`,
        `/* url(${far}) */.a[title="url(${far})"]{content:"${far}"}`,
        `@namespace url(${far});`,
        `.a{background:url(${far} x)}`,
        `.a{background:url("${far}\n")}`,
    ])("names none for %s", (css) => {
        expect(found(css)).toEqual([]);
    });

    it.each([
        ["image-set(var(--x) 1x)", (piece: string) => `.a{background:${piece}}`],
        [`"data:text/css,@import '${far}'"`, (piece: string) => `@import ${piece};`],
        [`"data:image/svg+xml,<svg><image href='${far}'/></svg>#a"`, (piece: string) => `.a{filter:url(${piece})}`],
        ["url(http:far.example/leak)", (piece: string) => `.a{background:${piece}}`],
        ["url(ftp://far.example/leak)", (piece: string) => `.a{background:${piece}}`],
        // Chrome takes this name, other browsers do not.
        ["url(https://a%20b.far.example/leak)", (piece: string) => `.a{background:${piece}}`],
        ["url(https://../leak)", (piece: string) => `.a{background:${piece}}`],
        // Firefox reads on after the first bracket.
        [`url(a \\) url(${far})`, (piece: string) => `.a{background:${piece}}`],
    ])("hands out what it cannot read: %s", (piece, css) => {
        expect(found(css(piece))).toEqual([piece]);
    });

    it("finds a template's sheet behind and around a comment that names the tag", () => {
        const sheets = ["/* <style> */.a{color:red}", ".b{color:red}"];
        const html = `<!-- <style> goes here -->${sheets.map((css) => `<style media="all">${css}</style>`).join("")}`;
        expect(guiHtmlStyles(html)).toEqual(expect.arrayContaining(sheets));
    });

    // Each of them could go to the end of the text, and every drawn message reads the template.
    it.each(["<style>", "/style="])("takes no more than ten styles from a text full of %s", (piece) => {
        expect(guiHtmlStyles(piece.repeat(3000)).length).toBeLessThanOrEqual(10);
    });
});

describe("rendered messages", () => {
    /** A message as a row shows it: with its styles in place, and with them taken out for the screen's shared sheets. */
    async function rendered(text: string) {
        const { html, styles } = trimMarkdownSharingStyles(await ParseMarkdown(text, null, "notrim"));
        return [await ParseMarkdown(text), html + styles.map(({ css }) => `<style>${css}</style>`).join("")];
    }

    it.each(Object.entries({ ...ways, ...relayed, ...dropped, Markdown: `![x](${far}) ![x][a]\n\n[a]: ${far}` }))(
        "name no other server for %s",
        async (_, text) => {
            for (const closed of await rendered(text)) {
                for (const root of [parse(closed), insert(closed)]) {
                    for (const found of requested(root)) expect(found).not.toMatch(/leak|far|hub-proxy/i);
                }
            }
        },
    );

    it.each([
        `Tom & "Jerry" <b>x</b> &lt;img src=x&gt; a < b; the style, the background, the src`,
        `![x](/api/asset/6162) <img src="picture.webp"><video src="blob:http://localhost:3000/3c8e"></video>`,
        `<div><p>open <i>and <b>crossed</i> tags</b><table><td background="/own.webp">x`,
        "```js\nconst src = `<img src='x'>`;\n```\n\n<!-- src --><svg><rect fill='url(#g)'/></svg>",
        `<p style='font-family:"A"; content:"\\"'>x</p>\n\n<style>.a{background:url(/own.webp)}</style>`,
    ])("without media of other servers stay as they are: %s", async (text) => {
        const kept = await ParseMarkdown(text, null, "normal", -1, {}, undefined, undefined, { mayLoad: null });
        expect(await ParseMarkdown(text)).toBe(kept);
    });

    it.each(["notrim", "pretranslate"] as const)(
        "keep the addresses in the %s text a translator gets",
        async (mode) => {
            const html = await ParseMarkdown(`<img src="${far}"><p style="background:url(${far})">x</p>`, null, mode);
            expect(html).toContain(`src="${far}"`);
            expect(html).toContain(`style="background:url(${far})"`);
            expect(html).not.toContain("held");
        },
    );

    it("give another program nothing of a closed address", async () => {
        const [closed] = await rendered(Object.values(ways).join("\n\n"));
        const copied = withoutClosedMedia(closed);
        expect(copied).not.toMatch(/held|leak|far\.example/);
        expect(copied).toContain('src="data:,"');
    });
});

describe("opened content", () => {
    /** The page after the person answered. */
    function open(html: string, mayLoad: (address: RemoteAddress) => boolean) {
        const root = insert(close(html));
        return { root, waiting: openRemoteMedia(root, mayLoad) };
    }

    it.each([
        ["an image", ways["an image"], "img", "src", far],
        ["candidates of an image", ways["candidates of an image"], "img", "srcset", `/own.webp 1x, ${far} 2x`],
        ["a video's poster", ways["a video's poster"], "video", "poster", far],
        ["a cell's background", ways["a cell's background"], "td", "background", far],
        ["a style attribute", ways["a style attribute"], "p", "style", `color:red;background:url("${far}")`],
        [
            "an address with escaped spaces",
            ways["an address with escaped spaces"],
            "p",
            "style",
            `background:url("https://far.example/my%20leak%20(1).png")`,
        ],
        ["an SVG image", ways["an SVG image with the old attribute"], "image", "xlink:href", far],
    ])("puts back %s for an allowed server", (_, html, element, attribute, value) => {
        const { root, waiting } = open(html, only("far.example"));
        expect(root.querySelector(element)!.getAttribute(attribute)).toBe(value);
        expect(waiting.size).toBe(0);
    });

    it("puts back a frame with its attributes, and only a player", () => {
        const html = `<iframe width="560" allowfullscreen="" src="https://www.youtube.com/embed/abc"></iframe>`;
        const { root, waiting } = open(html, none);
        expect(root.querySelector("img")!.getAttribute("width")).toBe("560");
        expect([...waiting]).toEqual([["www.youtube.com", "https://www.youtube.com/embed/abc"]]);
        expect(open(html, only("www.youtube.com")).root.innerHTML).toBe(html);
        const elsewhere = html.replace("/embed/abc", "/embed/../redirect?q=leak");
        expect(open(elsewhere, () => true).root.querySelector("iframe")).toBeNull();
    });

    it("starts a sound again whose source was put back", () => {
        const root = insert(close(`<audio><source src="${far}"></audio>`));
        let loads = 0;
        root.querySelector("audio")!.load = () => void loads++;
        openRemoteMedia(root, only("far.example"));
        expect(root.querySelector("source")!.getAttribute("src")).toBe(far);
        expect(loads).toBe(1);
    });

    it("names each server that still waits once, the same for http and https", () => {
        const { root, waiting } = open(
            `<img src="http://far.example/1"><img src="https://FAR.example./2"><p style="background:url(//far.example:81/3)">x</p>` +
                `<img src="/hub-proxy/4"><img src="ftp://files.example/5"><style>@import "https://css.example/6.css";</style>` +
                `<img src="https://${"a".repeat(260)}.example/7"><img src="https://[bad.example/8">`,
            only("other.example"),
        );
        expect([...waiting]).toEqual([
            ["far.example", "http://far.example/1"],
            ["far.example:81", "http://far.example:81/3"],
            ["sv.risuai.xyz", "http://localhost:3000/hub-proxy/4"],
        ]);
        for (const text of requested(root)) expect(text).not.toContain("example");
    });

    it("does not take a server for allowed because an object knows its name", () => {
        const allowed: string[] = [];
        const { waiting } = open(`<img src="https://constructor/leak">`, ({ server }) => allowed.includes(server));
        expect([...waiting.keys()]).toEqual(["constructor"]);
    });

    it("gives a stand-in that the card wrote itself nothing more than its address", () => {
        const held = (address: string, form = "held") =>
            `data:image/svg+xml;${form}=${Buffer.from(address).toString("hex")},`;
        const forged = [far, "javascript:alert(1)", "/api/asset/6162", "https://www.youtube.com/watch?v=leak"];
        const html = forged.map((address) => `<img src="${held(address)}"><img src="${held(address, "held-frame")}">`);
        const { root } = open(html.join(""), () => true);
        const opened = [...root.querySelectorAll("img, iframe")].flatMap((element) =>
            element.getAttribute("src")!.startsWith("data:") ? [] : [element.outerHTML],
        );
        expect(opened).toEqual([`<img src="${far}">`, `<img src="https://www.youtube.com/watch?v=leak">`]);
        expect(open(html[0], none).waiting.get("far.example")).toBe(far);
    });

    it("makes no other address out of the text behind an opened one", () => {
        const { root, waiting } = open(
            `<img srcset="https://far.example/a,&#11; https://other.example/leak">`,
            only("far.example"),
        );
        expect(root.querySelector("img")!.getAttribute("srcset")).toBe(
            "https://far.example/a%2C https://other.example/leak",
        );
        expect(waiting.size).toBe(0);
    });

    it("cannot end the CSS around it with an opened address", () => {
        const sheet = parse(
            close(`<style>.a{background:url("https://far.example/leak?a\\\\");color:red}</style>`),
        ).querySelector("style")!.textContent!;
        const waiting = new Map<string, string>();
        expect(openRemoteCss(sheet, none, waiting)).toBe(sheet);
        expect(waiting.get("far.example")).toBe("https://far.example/leak?a%5C");
        expect(openRemoteCss(sheet, only("far.example"), waiting)).toBe(
            `.a{background:url("https://far.example/leak?a%5C");color:red}`,
        );
    });

    it("loads nothing from another server through a quote in the allowed server's name", () => {
        const { root, waiting } = open(
            `<p style="background:url('https://a&quot;),image-set(\\'//far.example/leak\\');/*')">x</p>`,
            only(`a"),image-set('`),
        );
        expect(root.querySelector("p")!.getAttribute("style")).toBe(
            `background:url("https://a%22),image-set('//far.example/leak');/*")`,
        );
        expect(waiting.size).toBe(0);
    });
});
