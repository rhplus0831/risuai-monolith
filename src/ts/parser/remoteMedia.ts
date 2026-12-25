/** Media addresses in a card's text that lead to another server. */

const percentDecoded = (text: string) =>
    text.replace(/%([\da-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));

/** A `data:` address's header and its body as Latin-1 text, both ways where the header mentions base64. */
function readData({ pathname, search }: URL, length = Infinity): { type: string; texts: string[] } {
    const address = pathname + search;
    const comma = address.indexOf(",");
    if (comma < 0) return { type: percentDecoded(address), texts: [] };
    const type = percentDecoded(address.slice(0, comma));
    const text = percentDecoded(address.slice(comma + 1, comma + 1 + length));
    if (!/;\s*base64/i.test(type)) return { type, texts: [text] };
    const encoded = text.replace(/\s/g, "");
    try {
        // A cut body ends inside a group of four characters.
        return { type, texts: [text, atob(length === Infinity ? encoded : encoded.slice(0, encoded.length & ~3))] };
    } catch {
        return { type, texts: [text] };
    }
}

/** A `data:` playlist (HLS) names further files, and a browser that plays it requests them by itself. */
export function isDataPlaylist(url: URL): boolean {
    const { type, texts } = readData(url, 1024);
    return /mpegurl/i.test(type) || texts.some((text) => /^(?:\xef\xbb\xbf)?\s*#EXTM3U/i.test(text));
}
