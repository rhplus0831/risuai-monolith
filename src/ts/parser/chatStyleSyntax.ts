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

/** Detect image-loading functions in declaration values while allowing local SVG references. */
export function hasCssImageUrlValue(value: string): boolean {
    const name = /[#@]?(?:[\w\u0080-\uffff-]|\\(?:[0-9a-f]{1,6}(?:\r\n|[\t\n\f\r ])?|[^\n\f\r]))+/iy;
    const fragment = /[\t\n\f\r ]*(?:["'][\t\n\f\r ]*)?#/y;
    let quote = "";
    for (let i = 0; i < value.length; i++) {
        const c = value[i];
        if (quote) {
            if (c === "\\") i++;
            else if (c === quote) quote = "";
        } else if (c === '"' || c === "'") {
            quote = c;
        } else if (c === "/" && value[i + 1] === "*") {
            const end = value.indexOf("*/", i + 2);
            if (end < 0) return false;
            i = end + 1;
        } else {
            name.lastIndex = i;
            const token = name.exec(value);
            if (!token) continue;
            i = name.lastIndex - 1;
            if (value[i + 1] !== "(") continue;

            // CSS identifiers can spell an ASCII function name using simple or hex escapes.
            const functionName = token[0]
                .replace(/\\(?:([0-9a-f]{1,6})(?:\r\n|[\t\n\f\r ])?|([^\n\f\r]))/gi, (_, hex, literal) => {
                    if (!hex) return literal;
                    const code = parseInt(hex, 16);
                    return code < 128 ? String.fromCharCode(code) : "\ufffd";
                })
                .toLowerCase();
            if (functionName === "image-set" || functionName === "-webkit-image-set") return true;
            if (functionName === "url") {
                fragment.lastIndex = i + 2;
                if (!fragment.test(value)) return true;
            }
        }
    }
    return false;
}

/**
 * Remove declarations as units, so a semicolon in url(...) or quoted text cannot split one.
 * An incomplete image value consumes the rest of the attribute. Each character is scanned
 * once for boundaries, then a constant number of times within its declaration.
 */
export function withoutBackgroundUrls(style: string): string {
    const kept: string[] = [];
    let start = 0;
    let valueStart = -1;
    let quote = "";
    let depth = 0;
    for (let i = 0; i <= style.length; i++) {
        const c = style[i];
        if (i === style.length || (c === ";" && !quote && !depth)) {
            if (valueStart === -1 || !hasCssImageUrlValue(style.slice(valueStart, i))) {
                kept.push(style.slice(start, i + 1));
            }
            start = i + 1;
            valueStart = -1;
            continue;
        }
        if (!quote && c === "/" && style[i + 1] === "*") {
            const end = style.indexOf("*/", i + 2);
            i = end < 0 ? style.length - 1 : end + 1;
            continue;
        }
        if (c === "\\") {
            if (i + 1 < style.length) i++;
        } else if (quote) {
            if (c === quote) quote = "";
        } else if (c === "'" || c === '"') {
            quote = c;
        } else if (c === "(") {
            depth++;
        } else if (c === ")" && depth) {
            depth--;
        } else if (c === ":" && !depth && valueStart === -1) {
            valueStart = i + 1;
        }
    }
    return kept.join("");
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
