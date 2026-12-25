import { isPlaylistText, PLAYLIST_HEAD } from "../../../shared/assetMime.ts";
import { cssAddresses } from "./chatStyleSyntax";

/**
 * Closes the addresses of other servers in rendered content, and opens them again. A browser requests a file as soon as
 * its address is in the page, and a card can have private text filled into it. So a stand-in holds the address in hex
 * and draws the server's name, until the live page puts it back for a server the person agreed to. Stored or sent text
 * is never closed. The caller says what may load; nothing here knows about cards.
 */

export type RemoteAddress = {
    /** As `URL.host` spells it, without a final dot, so http and https are one server. */
    server: string;
    href: string;
    /** A style sheet for the whole app: agreeing to a server's pictures does not cover it. */
    imported: boolean;
};
export type MayLoad = (address: RemoteAddress) => boolean;

/** Realm, which receives what this app's own `/hub-proxy` is asked for (`server/src/routes/proxy.ts`). */
const RELAYED_SERVER = "sv.risuai.xyz";
const PLAYER = "https://www.youtube.com/embed/";
const SVG = "http://www.w3.org/2000/svg";
/** The elements that can hold an address. A new kind of element or attribute has to be added here. */
const HOLDERS = "[src], [srcset], [poster], [background], [style], style, template, svg, svg *";
const standIn = /^data:image\/svg\+xml;held(-frame)?=([\da-f]*),/;

const percentDecoded = (text: string) =>
    text.replace(/%([\da-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));

/** A `data:` address's header and its body as Latin-1 text, both ways where the header mentions base64 of any kind. */
function readData({ pathname, search }: URL, length = Infinity): { type: string; texts: string[] } {
    const address = pathname + search;
    const body = address.split(",", 1)[0].length + 1;
    const type = percentDecoded(address.slice(0, body - 1));
    const texts = [percentDecoded(address.slice(body, body + length))];
    if (/;\s*base64/i.test(type)) texts.push(Buffer.from(texts[0], "base64").toString("latin1"));
    return { type, texts };
}

export function isDataPlaylist(url: URL): boolean {
    const { type, texts } = readData(url, PLAYLIST_HEAD);
    return /mpegurl/i.test(type) || texts.some(isPlaylistText);
}

/**
 * A `data:` document of which a part is used (`filter: url(data:...#blur)`) can load files itself, unlike a picture. So
 * it may hold no address but the SVG namespaces, nor a reference, escape, encoding or cut that could spell one.
 */
function namesFiles(url: URL): boolean {
    if (!url.hash) return false;
    const names =
        /http|data:(?!image\/(?:png|jpe?g|gif|webp|avif|bmp)[;,])|&(?!(?:amp|lt|gt|quot|apos);)|<!entity|[<:]style[^<]*<(?!\/)|[\\\0\x1b]/i;
    return readData(url).texts.some((text) => names.test(text.replace(/[\t\n\r]|http:\/\/www\.w3\.org\//gi, "")));
}

/** Where an address stands. Without a mark it is a file for an HTML element. */
type Place = {
    imported?: boolean;
    /** The browser can use a part of the document it names. */
    part?: boolean;
    playable?: boolean;
    picture?: boolean;
    frame?: boolean;
};

/** Reads an address as the browser would: this app's own, one that nothing may request, or one on another server. */
function readAddress(value: string, { imported = false, part, playable }: Place): "own" | "never" | RemoteAddress {
    // A picture or font inside the content names nothing, and it can be large. The URL parser drops line breaks and tabs.
    const plain = /^data:(?:image\/(?:png|jpe?g|gif|webp|avif|bmp)[;,]|font\/|application\/(?:x-)?font)/i;
    if (!playable && !imported && plain.test(value)) return "own";
    let url: URL;
    try {
        url = new URL(value, document.baseURI);
    } catch {
        return "never";
    }
    if (url.protocol === "blob:") return "own";
    if (url.protocol === "data:") {
        // A style sheet names files as well. Only a stand-in without content holds none.
        const sheet = imported && value.replace(standIn, "") !== "";
        return sheet || (playable && isDataPlaylist(url)) || (part && namesFiles(url)) ? "never" : "own";
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") return "never";
    // In CSS a quote (servers' names may hold one) would end the address early, and a backslash hide its end.
    const href = url.href.replaceAll("\\", "%5C").replaceAll('"', "%22");
    if (url.origin === new URL(document.baseURI).origin) {
        // `https:name` is a path here, but names a server in a file or another program that gets the HTML.
        if (/^https?:(?![\\/]{2})/i.test(value.replace(/^[\0- ]+|[\t\n\r]/g, ""))) return "never";
        let path = url.pathname;
        // The router decodes the path, and whatever stands before it can have done so already.
        for (let i = 0; i < 5; i++) path = percentDecoded(path);
        return /hub-proxy/i.test(path) ? { server: RELAYED_SERVER, href, imported } : "own";
    }
    const name = url.hostname.replace(/\.+$/, "");
    // No server has a longer name, or one of dots.
    if (!name || url.hostname.length > 255) return "never";
    return { server: name + (url.port && `:${url.port}`), href, imported };
}

/** What takes the place of an address, or `undefined` to keep it. `value` is missing where only a browser knows it. */
type Change = (value: string | undefined, place: Place) => string | undefined;

function changeCss(text: string, change: Change): string {
    let out = "";
    let from = 0;
    for (const { start, end, value, bad, imported } of cssAddresses(text)) {
        const next = change(value, { imported, part: true });
        if (next === undefined) continue;
        const quoted = /["']/.test(text[start]);
        // What no browser accepts stays that way, so that the declaration before it still counts.
        const closed = bad ? (quoted ? '"\n' : "url(? ?)") : quoted ? `"${next}"` : `url("${next}")`;
        out += text.slice(from, start) + closed;
        from = end;
    }
    return out + text.slice(from);
}

/** Splits the candidates as the HTML standard does: a comma can be part of an address. */
function changeSrcset(text: string, change: Change): string {
    let out = "";
    let from = 0;
    const candidate = /[\t\n\f\r ,]*([^\t\n\f\r ,][^\t\n\f\r ]*)/y;
    for (let match; (match = candidate.exec(text));) {
        let i = candidate.lastIndex;
        const start = i - match[1].length;
        while (i > start && text[i - 1] === ",") i--;
        const next = change(text.slice(start, i), { picture: true });
        if (next !== undefined) {
            // A comma at the end would end the candidate, and its size would become the next address.
            out += text.slice(from, start) + next.replace(/,$/, "%2C");
            from = i;
        }
        // The size after the address ends at the first comma outside parentheses.
        for (let inside = false; i < text.length && (inside || text[i] !== ","); i++) {
            if (text[i] === "(") inside = true;
            else if (text[i] === ")") inside = false;
        }
        candidate.lastIndex = i;
    }
    return out + text.slice(from);
}

/** Style sheets with their addresses closed, by their text. */
export type ClosedSheets = Map<string, string>;

/** Closes a style sheet. A row does it again with every streamed text, so large sheets are kept, at most 4 MB. */
function changeSheet(css: string, change: Change, sheets?: ClosedSheets): string {
    const kept = sheets?.get(css);
    if (kept !== undefined) return kept;
    const next = changeCss(css, change);
    if (sheets && css.length >= 10_000) {
        sheets.set(css, next);
        let length = 0;
        for (const [text, closed] of [...sheets].reverse()) {
            length += text.length + closed.length;
            if (length > 2_000_000) sheets.delete(text);
        }
    }
    return next;
}

/** Runs `change` over every address in `root` that a browser requests by itself. Returns the elements it changed. */
function changeAddresses(root: ParentNode, change: Change, sheets?: ClosedSheets): Element[] {
    const changed: Element[] = [];
    for (const element of [root as Element, ...root.querySelectorAll(HOLDERS)]) {
        const kind = element.localName;
        if (kind === "template")
            changed.push(...changeAddresses((element as HTMLTemplateElement).content, change, sheets));
        if (kind === "style") {
            const css = element.textContent ?? "";
            const next = changeSheet(css, change, sheets);
            // A browser skips the text of elements inside, which would split a name differently.
            if (next !== css || element.firstElementChild) {
                element.textContent = next;
                changed.push(element);
            }
        }
        const svg = element.namespaceURI === SVG;
        let frame: string | undefined;
        for (const attribute of Array.from(element.attributes ?? [])) {
            const { name, value } = attribute;
            const link = /^(?:xlink:)?href$/.test(name);
            let next: string | undefined;
            if (name === "srcset") next = changeSrcset(value, change);
            else if (name === "background") next = change(value, {});
            else if (name === "src") {
                const playable = /^(?:audio|video|source|track)$/.test(kind);
                next = change(value, { picture: true, frame: kind === "iframe", playable });
            } else if (name === "poster") next = change(value, { picture: true });
            else if (link) {
                // The address of a link loads on a click only.
                if (svg && kind !== "a") next = change(value, { picture: true, part: true });
            } else if (svg || name === "style") next = changeCss(value, change);
            if (next === undefined || next === value) continue;
            if (name === "src" && (kind === "iframe" || standIn.exec(value)?.[1])) {
                frame = next;
                continue;
            }
            // The parser takes names that `setAttribute` refuses.
            attribute.value = next;
            changed.push(element);
        }
        if (frame === undefined) continue;
        // A frame would run the stand-in as a page, so a picture with the frame's attributes takes its place.
        const other = element.ownerDocument.createElement(kind === "iframe" ? "img" : "iframe");
        for (const attribute of Array.from(element.attributes)) {
            element.removeAttributeNode(attribute);
            if (attribute.name === "src") attribute.value = frame;
            other.setAttributeNode(attribute);
        }
        element.replaceWith(other);
        changed.push(other);
    }
    return changed;
}

/** The end of a long name says whose server it is. */
function box(server: string) {
    const name = server.length > 32 ? `…${server.slice(-31)}` : server;
    return encodeURIComponent(
        `<svg xmlns="${SVG}" width="280" height="64" viewBox="0 0 280 64"><rect width="280" height="64" rx="6" fill="#555"/>` +
            `<text x="140" y="37" fill="#fff" font-family="sans-serif" font-size="13" text-anchor="middle">` +
            `${name.replace(/[&<>]/g, "")}</text></svg>`,
    );
}

/**
 * Closes every address in an inert tree that is not this app's own and that `mayLoad` does not let through. `sheets`
 * keeps closed style sheets for the next call, which must have the same `mayLoad` with the same answers.
 */
export function closeRemoteMedia(root: ParentNode, mayLoad: MayLoad, sheets?: ClosedSheets) {
    const close: Change = (value, place) => {
        const address = value === undefined ? "never" : readAddress(value, place);
        if (address === "own" || (address !== "never" && mayLoad(address))) return undefined;
        const held = Buffer.from(value ?? "").toString("hex");
        const drawing = place.picture ? box(address === "never" ? "?" : address.server) : "";
        return `data:image/svg+xml;held${place.frame ? "-frame" : ""}=${held},${drawing}`;
    };
    changeAddresses(root, close, sheets);
}

/** Puts an address back where `mayLoad` lets it through now, and notes one example for each other server. */
function opening(mayLoad: MayLoad, waiting: Map<string, string>): Change {
    return (value, place) => {
        const held = standIn.exec(value ?? "");
        if (!held) return undefined;
        // The card can write a stand-in itself, so what it holds is read like any other address.
        const address = readAddress(Buffer.from(held[2], "hex").toString("utf-8"), place);
        if (typeof address === "string" || (held[1] && !address.href.startsWith(PLAYER))) return undefined;
        if (mayLoad(address)) return address.href;
        if (!address.imported && !waiting.has(address.server)) waiting.set(address.server, address.href);
        return undefined;
    };
}

/** Opens the closed content of `root`. Returns the servers that still wait, each with an example address. */
export function openRemoteMedia(root: ParentNode, mayLoad: MayLoad): Map<string, string> {
    const waiting = new Map<string, string>();
    for (const { localName, parentElement } of changeAddresses(root, opening(mayLoad, waiting))) {
        // A player in the page looks at its sources only once.
        if (localName === "source" && parentElement?.isConnected && parentElement instanceof HTMLMediaElement) {
            parentElement.load();
        }
    }
    return waiting;
}

/** `openRemoteMedia` for a closed style sheet that is not in the tree. Adds to `waiting`. */
export function openRemoteCss(text: string, mayLoad: MayLoad, waiting: Map<string, string>): string {
    return changeCss(text, opening(mayLoad, waiting));
}

/** An address with its kind of place: what is harmless as a picture can name servers as a style sheet. */
const inItsPlace = (value: string, { imported }: Place) => `${imported ? "@import" : "url"} ${value}`;

/** CSS with each address closed that `keep` does not take, also one of this app or one that only a browser can tell. */
export const closeCssAddresses = (css: string, keep: (address: string) => boolean): string =>
    changeCss(css, (value, place) =>
        value !== undefined && keep(inItsPlace(value, place)) ? undefined : "data:image/svg+xml;held=,",
    );

/**
 * The addresses in CSS that goes into the page as it is. The question before a plugin's save takes `remote` from here,
 * and where CBS puts CSS together, only an address with a `key` from here loads. So nothing loads that no question named.
 */
export function judgedCssAddresses(text: string): { key?: string; remote?: RemoteAddress | string }[] {
    return cssAddresses(text).flatMap(({ start, end, value, bad, imported }) => {
        const piece = text.slice(start, end);
        // No browser requests a cut address, but after an escaped bracket Firefox reads on where others still skip.
        if (bad) return piece.includes("\\)") ? { remote: piece } : [];
        if (value === undefined) return { remote: piece };
        const key = inItsPlace(value, { imported });
        const address = readAddress(value, { imported, part: true });
        return { key, remote: address === "own" ? undefined : address === "never" ? piece : address };
    });
}

/**
 * The addresses on other servers in such CSS. One that nothing may request is there as its piece of the text: this
 * browser cannot tell whose it is, though another may, or it is a file that can name others.
 */
export const remoteCssAddresses = (text: string): (RemoteAddress | string)[] =>
    judgedCssAddresses(text).flatMap(({ remote }) => remote ?? []);

/** The servers that the closed picture, sound or video at `target` waits for. A tap on a link or button is its own. */
export function closedMediaAt(target: EventTarget | null): Map<string, string> {
    if (!(target instanceof Element) || target.closest("a, button, label, [risu-btn], [risu-trigger]"))
        return new Map();
    const media = target.closest("picture, audio, video, svg") ?? target.closest("img, input");
    return media ? openRemoteMedia(media, () => false) : new Map();
}

/** Whether HTML or CSS holds something closed. */
export const holdsClosedMedia = (text: string) => text.includes("data:image/svg+xml;held");

/** HTML for another program, which must not get the address behind something closed. */
export const withoutClosedMedia = (html: string) =>
    html.replace(/data:image\/svg\+xml;held[\w%=,.~!*'()-]*/g, "data:,");
