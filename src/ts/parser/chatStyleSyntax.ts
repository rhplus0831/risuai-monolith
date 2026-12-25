/**
 * Search each body once, including when a stream hasn't delivered the closing tag yet.
 * The encoder handles ordinary styles, the translator protects only encoded blocks, and
 * proofs inspect both and leave unquoted '<' in the remainder for the caller to reject.
 */
export function replaceStyleBlocks(
    text: string,
    mode: "encode" | "inspect" | "translate",
    replace: (block: { encoded: boolean; attributes: string; body: string; raw: string }) => string,
) {
    const opening =
        mode === "encode"
            ? /<style(?=[\s>])/gi
            : mode === "translate"
              ? /<(risu-)style(?=[\s>])/gi
              : /<(risu-)?style(?=[\s>])/gi;
    const styleEnd = /<\/style\s*>/gi;
    const encodedEnd = /<\/risu-style\s*>/gi;
    let from = 0;
    let result = "";
    for (let match; (match = opening.exec(text));) {
        const encoded = !!match[1];
        const attributes = opening.lastIndex;
        let end = attributes;
        for (; end < text.length && text[end] !== ">"; end++) {
            const char = text[end];
            if (mode === "inspect" && char === "<") return result + text.slice(from);
            if (char === '"' || char === "'") {
                end = text.indexOf(char, end + 1);
                if (end === -1) return result + text.slice(from);
            }
        }
        const closing = encoded ? encodedEnd : styleEnd;
        closing.lastIndex = end + 1;
        const close = closing.exec(text);
        if (!close) break;
        result +=
            text.slice(from, match.index) +
            replace({
                encoded,
                attributes: text.slice(attributes, end),
                body: text.slice(end + 1, close.index),
                raw: text.slice(match.index, closing.lastIndex),
            });
        opening.lastIndex = from = closing.lastIndex;
    }
    return result + text.slice(from);
}

type CssToken = {
    type: "string" | "url" | "function" | "at" | "name" | "other";
    /**
     * Without quotes and escapes; names in lower case. Browsers can read a function named `?`, or a `url(...)`
     * without a value, differently.
     */
    value?: string;
    /** A string cut by a line break or an unquoted `url(...)` that no browser accepts. Its declaration does not count. */
    bad?: boolean;
    start: number;
    end: number;
};

/** In these a plain string is an address. */
const cssAddressFunction = /^(?:url|src|image|(?:-webkit-)?image-set)$/;
/** What an image function can hold itself. Any other function in it, such as `var()`, can turn into an address. */
const cssImagePart = /^(?:url|src|type|calc|image|element|(?:-webkit-)?(?:image-set|cross-fade)|(?!--).*gradient)$/;

const cssSpace = /[\t\n\f\r ]*/y;
const cssName = /(?:[\w\0\u0080-\uffff-]|\\(?:[\da-f]{1,6}(?:\r\n|[\t\n\f\r ])?|[^\n\f\r]))+/iy;
const cssEscape = /\\(?:([\da-f]{1,6})(?:\r\n|[\t\n\f\r ])?|(\r\n|[\n\f\r])|([^]))/gi;
/** Matches the characters that end a string or an unquoted `url(`, and each escape on the way there. */
const cssEndOf = (ends: string) =>
    new RegExp(String.raw`\\(?:[\da-f]{1,6}(?:\r\n|[\t\n\f\r ])?|\r\n|[^])|[${ends}]`, "gi");
const cssEnds = { '"': cssEndOf('"\n\f\r'), "'": cssEndOf("'\n\f\r"), ")": cssEndOf(")") };

function cssEnd(text: string, from: number, close: keyof typeof cssEnds): number {
    const end = cssEnds[close];
    end.lastIndex = from;
    for (let match; (match = end.exec(text));) if (match[0][0] !== "\\") return match.index;
    return text.length;
}

const cssUnescape = (text: string) =>
    text.replace(cssEscape, (_, hex?: string, lineBreak?: string, char?: string) => {
        if (!hex) return lineBreak ? "" : char!;
        const code = parseInt(hex, 16);
        return code === 0 || code > 0x10ffff || (code >= 0xd800 && code < 0xe000)
            ? "\ufffd"
            : String.fromCodePoint(code);
    });

/**
 * Cuts CSS text where a browser's tokenizer cuts it, so nothing can hide from the readers below: an unescaped line
 * break ends a string, an unquoted `url(` runs to the first unescaped parenthesis, and escapes can spell any name.
 */
export function* cssTokens(text: string): Generator<CssToken> {
    for (let i = 0; i < text.length;) {
        const start = i;
        const c = text[i];
        if (c === "/" && text[i + 1] === "*") {
            const end = text.indexOf("*/", i + 2);
            i = end < 0 ? text.length : end + 2;
        } else if (text.startsWith("<!--", i)) {
            i += 4;
        } else if (c === '"' || c === "'") {
            const end = cssEnd(text, i + 1, c);
            i = text[end] === c ? end + 1 : end;
            const bad = end < text.length && text[end] !== c;
            yield { type: "string", value: cssUnescape(text.slice(start + 1, end)), bad, start, end: i };
        } else {
            const mark = c === "@" || c === "#" ? 1 : 0;
            cssName.lastIndex = i + mark;
            const name = cssName.exec(text)?.[0];
            if (!name) {
                i++;
                if (!/[\t\n\f\r ]/.test(c)) yield { type: "other", value: c, start, end: i };
                continue;
            }
            i += mark + name.length;
            let value = cssUnescape(name).toLowerCase();
            if (text[i] === "(") {
                // The CSS standard lets some characters outside ASCII end a name, which browsers take as part of it.
                let tail = name.length;
                while (tail && name[tail - 1] > "\0" && name[tail - 1] < "\x80") tail--;
                if (tail && cssAddressFunction.test(cssUnescape(name.slice(tail)).toLowerCase())) value = "?";
            }
            if ((mark && value !== "?") || text[i] !== "(") {
                yield { type: c === "@" ? "at" : "name", value, start, end: i };
                continue;
            }
            i++;
            if (value === "url") {
                cssSpace.lastIndex = i;
                const inner = i + cssSpace.exec(text)![0].length;
                if (text[inner] !== '"' && text[inner] !== "'") {
                    const end = cssEnd(text, inner, ")");
                    i = Math.min(end + 1, text.length);
                    const address = text.slice(inner, end);
                    // Without quotes these need an escape, which a line break cannot have.
                    const plain = address.replace(cssEscape, (_, _hex, lineBreak) => (lineBreak ? '"' : ""));
                    const bad = /["'(\x01-\x1f\x7f ]/.test(plain.replace(/[\t\n\f\r ]+$/, ""));
                    // Firefox does not take a backslash after a bare space as an escape, so `\)` ends the address there.
                    yield { type: "url", value: bad ? undefined : cssUnescape(address), bad, start, end: i };
                    continue;
                }
            }
            yield { type: "function", value, start, end: i };
        }
    }
}

export type CssAddress = {
    /** The part of the text to replace: a whole unquoted `url(...)`, or a string with its quotes. */
    start: number;
    end: number;
    /** Undefined when only the browser can tell the address, as in `image-set(var(--a) 1x)`. */
    value?: string;
    /** See `CssToken`. */
    bad?: boolean;
    /** The address of an `@import`. */
    imported: boolean;
};

/** Every address that CSS text can make a browser request, in order. The name in an `@namespace` is not one. */
export function cssAddresses(text: string): CssAddress[] {
    const found: CssAddress[] = [];
    if (!/[(@]/.test(text)) return found;
    /** `owner` is the innermost function around the block, itself for a function; `unknown` see `CssAddress.value`. */
    type Block = { close: string; name: string; start: number; from: number; unknown: boolean; owner?: Block };
    const blocks: Block[] = [];
    // The at-rule whose address has not come yet. `@namespace` takes one name before it.
    let rule: "" | "import" | "namespace" | "namespace name" = "";
    const endBlock = (end: number) => {
        const { unknown, from, start } = blocks.pop()!;
        if (!unknown) return;
        found.length = from;
        found.push({ start, end, imported: false });
    };
    for (const { type, value, bad, start, end } of cssTokens(text)) {
        const owner = blocks.at(-1)?.owner;
        if (type === "string" || type === "url") {
            const requested = type === "url" || rule === "import" || cssAddressFunction.test(owner?.name ?? "");
            if (requested && (rule === "" || rule === "import")) {
                found.push({ start, end, value, bad, imported: rule === "import" });
            }
            rule = "";
        } else if (type === "at") {
            rule = value === "import" || value === "namespace" ? value : "";
        } else if (type === "name") {
            if (rule !== "import") rule = rule === "namespace" ? "namespace name" : "";
        } else {
            const close = type === "function" ? ")" : { "(": ")", "[": "]", "{": "}" }[value];
            if (close) {
                const block: Block = { close, name: value, start, from: found.length, unknown: value === "?", owner };
                if (type === "function") {
                    block.owner = block;
                    if (owner && owner.name !== "url" && cssAddressFunction.test(owner.name)) {
                        owner.unknown ||= !cssImagePart.test(value);
                    }
                }
                blocks.push(block);
            } else if (value === blocks.at(-1)?.close) {
                endBlock(end);
            }
            if (value !== "url" && (rule !== "import" || /[;{}]/.test(value))) rule = "";
        }
    }
    while (blocks.length) endBlock(text.length);
    return found;
}

/** Detect image-loading functions in declaration values while allowing local SVG references. */
export function hasCssImageUrlValue(value: string): boolean {
    if (!value.includes("(")) return false;
    for (const token of cssTokens(value)) {
        if (token.type === "function" && /^(?:-webkit-)?image-set$/.test(token.value)) return true;
    }
    return cssAddresses(value).some((address) => !/^\s*#/.test(address.value ?? ""));
}

/**
 * Remove declarations as units, so a semicolon in url(...) or quoted text cannot split one.
 * An incomplete image value consumes the rest of the attribute.
 */
export function withoutBackgroundUrls(style: string): string {
    let kept = "";
    let start = 0;
    let depth = 0;
    const endDeclaration = (end: number) => {
        const declaration = style.slice(start, end);
        if (!hasCssImageUrlValue(declaration)) kept += declaration;
        start = end;
    };
    for (const { type, value, end } of cssTokens(style)) {
        if (type === "function") depth++;
        else if (type !== "other") continue;
        else if (value === "(") depth++;
        else if (value === ")" && depth) depth--;
        else if (value === ";" && !depth) endDeclaration(end);
    }
    endDeclaration(style.length);
    return kept;
}

/** Whether each selector starts with the scope and goes on below it, not beside it. */
function isScoped(selectors: CssToken[]): boolean {
    for (let from = 0; ;) {
        const [dot, name, next] = selectors.slice(from, from + 3);
        if (dot?.value !== "." || name?.value !== "chattext" || !next || next.start === name.end) return false;
        if (next.value === "~" || next.value === "+") return false;
        const comma = selectors.findIndex(({ type, value }, i) => i >= from && type === "other" && value === ",");
        if (comma < 0) return true;
        from = comma + 1;
    }
}

/** The at-rules with a block that css-tools knows. It takes any other for a selector, and the scope makes it void. */
const cssAtRule =
    /^(?:media|supports|container|layer|starting-style|page|font-face|host|[-\w]*(?:keyframes|document))$/;

/**
 * Throws unless every rule a browser finds in scoped CSS stays inside the messages. css-tools ends names and blocks
 * elsewhere in `@page a;button{...}` or `.a{body:has(&) button{...}}`, and those selectors never got the scope. There
 * it also overlooks at-rules it does not know, like `@property`, which can change a variable of the app.
 * Takes the name off each `@font-face` that uses one of `fonts`, the font list of the app's own text. A font counts for
 * the whole page, so it could draw other words into the app's buttons and dialogs. WebKit, the engine of Safari, looks
 * for generic fonts among the page's own first, for `sans-serif` under the name `-webkit-sans-serif`.
 */
export function confineCss(text: string, fonts: string): string {
    // In upper case, because browsers also match letters like the long s, which is an s only there.
    const family = (tokens: Iterable<CssToken>) =>
        Array.from(tokens, ({ value = "" }) => value.toLowerCase().toUpperCase()).join(" ");
    const own = `${fonts},system-ui,sans-serif`.split(",").map((font) => family(cssTokens(font)));
    let kept = "";
    let from = 0;
    /** `rule`: a scoped rule. Whatever nests in it is relative to it, unless it names its parent with `&`. */
    const blocks: ("group" | "rule" | "keyframes" | "font-face")[] = [];
    const brackets: string[] = [];
    /** Since the last semicolon or brace, without what brackets hold. */
    let statement: CssToken[] = [];
    let parent = false;
    for (const token of cssTokens(text)) {
        const mark = token.type === "other" ? token.value! : token.type === "function" ? "(" : "";
        const inside = brackets.length > 0;
        parent ||= mark === "&";
        if (inside && mark === brackets.at(-1)) brackets.pop();
        else if (mark === "(") brackets.push(")");
        else if (mark === "[") brackets.push("]");
        else if (mark === "{" && inside) brackets.push("}");
        if (inside) continue;
        const block = blocks.at(-1) ?? "group";
        const at = statement[0]?.type === "at" ? statement[0].value! : undefined;
        if (block === "font-face" && /[;}]/.test(mark) && statement[0]?.value === "font-family") {
            if (own.includes(family(statement.slice(2)).replace(/^-WEBKIT-/, ""))) {
                kept += text.slice(from, statement[0].start);
                from = token.start;
            }
        }
        if (mark === "{") {
            const inScope = at === undefined ? block !== "group" || isScoped(statement) : cssAtRule.test(at);
            if (!inScope || (block === "rule" && parent)) throw new Error("CSS rule outside the message");
            if (at?.endsWith("keyframes")) blocks.push("keyframes");
            else if (at === "font-face") blocks.push(at);
            else blocks.push(at !== undefined || block !== "group" ? block : "rule");
        } else if (mark === "}" && blocks.length > 0) blocks.pop();
        else if (mark !== ";" || (blocks.length === 0 && at === undefined)) {
            statement.push(token);
            continue;
        }
        statement = [];
        parent = false;
    }
    return kept + text.slice(from);
}

/**
 * css-tools tries alternative token boundaries when an @import, @charset or @namespace
 * string is unfinished. Verify its first reading reaches a semicolon or EOF before parsing.
 * Scan once, skipping comments and quoted content that can themselves name an at-rule.
 */
export function checkCssStatementStrings(text: string): void {
    if (!/@(?:import|charset|namespace)/i.test(text)) return;
    let statement = false;
    let quote = "";
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (quote) {
            // In these three statements css-tools consumes only a backslash before the
            // matching quote as an escape. In ordinary strings skip any escaped character.
            if (c === "\\" && (!statement || text[i + 1] === quote)) i++;
            else if (c === quote) quote = "";
        } else if (c === "'" || c === '"') {
            quote = c;
        } else if (statement) {
            if (c === ";") statement = false;
        } else if (c === "/" && text[i + 1] === "*") {
            const end = text.indexOf("*/", i + 2);
            if (end < 0) throw new Error("Unterminated CSS comment");
            i = end + 1;
        } else if (c === "@") {
            const atRule = text.slice(i, i + 10).toLowerCase();
            statement =
                atRule.startsWith("@import") || atRule.startsWith("@charset") || atRule.startsWith("@namespace");
        }
    }
    if (quote) throw new Error("Unterminated CSS string");
}
