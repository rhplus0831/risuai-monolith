import DOMPurify from "dompurify";
import escapeHtml from "lodash/escape";
import { v4 as uuidv4 } from "uuid";
import { showCbs } from "../../../shared/cbs/evaluator.ts";
import { CbsLimitError, type CbsLimits } from "../../../shared/cbs/limits.ts";
import { cssTokens } from "./chatStyleSyntax";
import { closeCssAddresses, closeRemoteMedia, judgedCssAddresses, type MayLoad } from "./remoteMedia";

export { escapeHtml };

/** The export policy also applies to translated HTML, without parsing it as Markdown again. */
export function sanitizeExportHtml(data: string, arg: { forbidTags?: string[]; mayLoad?: MayLoad } = {}) {
    const config = {
        FORBID_TAGS: ["a", "style", ...(arg.forbidTags || [])],
        FORBID_ATTR: ["style", "href", "class"],
    };
    if (!arg.mayLoad || !data.includes("<")) return DOMPurify.sanitize(data, config);
    const root = DOMPurify.sanitize(data, { ...config, RETURN_DOM: true }) as HTMLElement;
    closeRemoteMedia(root, arg.mayLoad);
    return root.innerHTML;
}

/** Stands for CBS in CSS text. The tokenizer reads it as a part of a name, as most values are. */
const CBS_MARK = "\uFDD0";

/** A GUI template with one kind of line break, and the legacy names as tags. */
const readTemplate = (html: string) => html.replace(/\r\n?/g, "\n").replace(/<(user|char|bot)>/gi, "{{$1}}");

/** Cuts CSS into its own text and, at odd places, the CBS tags, each with the tags in it. An open tag is own text. */
function splitCbs(css: string): string[] {
    const parts = [""];
    let depth = 0;
    for (const piece of css.replaceAll(CBS_MARK, "").split(/(\{[{#]|\}\})/)) {
        if ((piece === "{{" || (piece === "{#" && depth)) && !depth++) parts.push("");
        parts[parts.length - 1] += piece;
        if (piece === "}}" && depth && !--depth) parts.push("");
    }
    return depth ? [...parts.slice(0, -2), parts.slice(-2).join("")] : parts;
}

/**
 * The CSS of a GUI template: every style sheet and `style=` in its text, also where no browser takes it for one. The
 * device that judges a plugin's save is not the only one that draws it, and browsers read `noscript` or `select`
 * differently. CSS with CBS in it keeps only the addresses that stand whole between the tags. No other one can load.
 */
export function guiHtmlStyles(html: string): string[] {
    const text = readTemplate(html);
    const tag = /<style(?=((?:[\t\n\f /](?:"[^"]*"|'[^']*'|[^"'<>])*)?>))/gi;
    const sheets = text.split(/<\/style(?=[\t\n\f />])/i).flatMap((part) => {
        // A comment can name the tag before a sheet or in it. Without a limit a text full of tags would take very long.
        const tags = Array.from(part.matchAll(tag)).slice(0, 10);
        return tags.map(({ index, 0: name, 1: rest }) => part.slice(index + name.length + rest.length));
    });
    const attribute = /[\t\n\f /"'](style[\t\n\f ]*=[\t\n\f ]*(?:(?=("[^"]*"|'[^']*'))|[^\t\n\f >"'][^\t\n\f >]*))/gi;
    const holders = Array.from(text.matchAll(attribute), ([, style, value = ""]) => `<p ${style}${value}>`).join("");
    const decoded = new DOMParser().parseFromString(holders, "text/html").querySelectorAll("p");
    return [...sheets, ...Array.from(decoded, (element) => element.getAttribute("style") ?? "")].map((css) => {
        if (!css.includes("{{")) return css;
        const marked = splitCbs(css).map((part, i) => (i % 2 ? `${CBS_MARK} ` : part));
        return closeCssAddresses(marked.join(""), (address) => !address.includes(CBS_MARK));
    });
}

/**
 * The body to draw for a GUI template that CBS has made into `finished`. It gets no CSS but `styles`: CBS can leave out
 * a part of a tag, and then a text or a comment behind it becomes a style.
 */
export function drawnGuiHtml(finished: string, styles: ReadonlySet<string>): HTMLElement {
    const page = new DOMParser().parseFromString(finished, "text/html");
    for (const element of page.querySelectorAll("style, [style]")) {
        // Only a sheet in HTML is drawn as one, not the text of a sheet in an SVG.
        if (element.tagName === "STYLE" && !styles.has(element.innerHTML)) element.textContent = "";
        if (!styles.has(element.getAttribute("style") ?? "")) element.removeAttribute("style");
    }
    return page.body;
}

/** What a macro gave, as text of a string in CSS. With `quote` it is a string of its own, between two others. */
function fitText(value: string, before: string, quote: string): string {
    const text = value.replace(/[^\p{L}\p{M}\p{N} ]/gu, (char) => `\\${char.codePointAt(0)!.toString(16)} `);
    // A blank ends an escape of the template. A lone backslash takes an icon's number, which is of no sign in an address.
    const escape = /(?<!\\)(?:\\\\)*\\([\da-f]{0,5})$/i.exec(before);
    if (escape?.[1] === "" && !quote) return parseInt(value, 16) > 127 && /^[\da-f]{2,6}$/i.test(value) ? value : " ";
    return (escape ? " " : "") + (quote ? `${quote} ${quote}${text}${quote} ${quote}` : text);
}

/**
 * What a macro gave, as it fits any other token of CSS: a value that begins and ends nothing in the text around it,
 * whatever that is. `before` is the template's text up to it, `next` the sign after the token, and `behind` the next
 * brace or semicolon. One that does not fit is left out of a declaration. Elsewhere it becomes a name that nothing has,
 * because a rule without its condition would always apply.
 */
function fitCss(value: string, type: string, before: string, next: string, behind: string): string {
    // No macro names a function or an at-rule, goes on with an escape or a `<!--`, or stands in an address that loads.
    if (type !== "name" || next === "(" || /(?:\\[\da-f]{0,5}|<!-?)$/i.test(before)) return "_";
    // Around nothing the template's text could close up to a comment, a `<!--` or a `-->`.
    if (!value) return /[/*<]$/.test(before) || (next === ">" && before.endsWith("-")) ? " " : "";
    if ((behind === ";" || behind === "}") && next !== ">") {
        // Colors, plain texts in quotes, numbers, names, and lists of them.
        const whole =
            /(?<![\p{L}\p{M}\p{N}_-])(?:rgba?|hsla?|hwb|(?:ok)?l(?:ab|ch))\([\w\s.,%/+-]*\)|(["'])[\p{L}\p{M}\p{N} ._-]*\1/giu;
        if (!/^[\p{L}\p{M}\p{N}\s#%.,+_-]*$/u.test(value.replace(whole, ""))) return " ";
        // Right behind a name a color would name another function. An escape takes one of the blanks.
        const blanks = /(?<!\\[\da-f]{0,6})[ \t\n\f:,(]$/i.test(before) ? "" : "  ";
        return value.replace(/\s+/g, " ").replace(/^ ?(?=[a-z]+\()/i, blanks);
    }
    // A selector and the condition of an at-rule take one name or number, and no `--` that makes a `-->`.
    const word = /^(?!-*$)(?:\+\d)?[\p{L}\p{M}\p{N}_-]*(?:\.\d+[a-z]*)?%?$/u;
    return word.test(value.trim()) ? value.trim() : "_";
}

/**
 * CSS as CBS has put it together, before `showCbs`: at even places the template's own text, and at odd ones what a macro
 * gave, or a tag that CBS has left as text.
 */
function fillCss(parts: string[], sheet: boolean): string {
    const css = parts.map((part, i) => (i % 2 ? CBS_MARK : part)).join("");
    // A value outside all tokens stands in a comment.
    const filled = parts.map((part, i) => (i % 2 ? " " : part));
    let i = parts.length - 2;
    let at = css.lastIndexOf(CBS_MARK);
    // Without one of these a text names no server, and asks this app's own for no more than a file.
    const address = /[/\\:?%]/;
    const tokens = [...cssTokens(css)];
    // Three strings would not do for one behind these properties. No `var()` can take it from there alone: the colon
    // comes along.
    const oneString = /^(?:list-style(?:-type)?|quotes)$/;
    let one = false;
    const single = tokens.map(({ type, value }, t) => {
        if (type === "other") one = value === ":" && oneString.test(tokens[t - 1]?.value ?? "");
        return one;
    });
    // Only what comes behind a selector tells it from a declaration, so this goes from the end to the start.
    let behind = sheet ? "" : ";";
    for (let t = tokens.length - 1; t >= 0; t--) {
        const { type, value = "", bad, start, end } = tokens[t];
        if (type === "other" && /[{;}]/.test(value)) behind = value;
        // `var()` can make an address of a string that a declaration holds, but not of three that draw the same text.
        const apart = at >= start && address.test(value);
        for (; i > 0 && at >= start; i -= 2, at = css.lastIndexOf(CBS_MARK, at - 1)) {
            if (at >= end) continue;
            const text = showCbs(parts[i]);
            const split = behind !== "{" && !single[t] && (apart || address.test(text));
            // A string that a line break cuts off is never drawn, and an icon's number would take the line break into it.
            if (type === "string" && !bad) filled[i] = fitText(text, parts[i - 1], split ? css[start] : "");
            // Browsers skip such a tag like an empty block, in a `style=` with the declaration behind it.
            else if (parts[i].startsWith("{{")) filled[i] = "{{}}";
            else filled[i] = fitCss(text, type, parts[i - 1], css[end], behind);
        }
    }
    return filled.join("");
}

/**
 * Only the owner's GUI template contributes markup and CSS. Keep its tags and the pieces of its CSS as opaque
 * references through a single CBS evaluation so blocks can still select and repeat them. Escape the finished text once,
 * including nested calls and loop slots, before restoring the references from this parse. `styles` starts as
 * `guiHtmlStyles` and gets the CSS that CBS has put together.
 */
export function parseGuiHtml(
    html: string,
    evaluate: (text: string) => string,
    limits: CbsLimits,
    styles: Set<string>,
): string {
    if (html.length > limits.maxWork) throw new CbsLimitError("work", limits);
    const template = document.createElement("template");
    const nonce = uuidv4();
    // Expand legacy names before parsing. Temporarily use ordinary elements for tables because HTML
    // moves text such as the condition around a row out of a table before CBS can evaluate it.
    const tablePrefix = `gui-${nonce}-`;
    template.innerHTML = readTemplate(html).replace(
        /<(\/?)(table|thead|tbody|tfoot|tr|td|th|caption|colgroup)(?=[\s/>])/gi,
        `<$1${tablePrefix}$2`,
    );
    const kept: string[] = [];
    /** A reference to a tag. Those to a piece of CSS start with `\uE002`. */
    const keep = (text: string, mark = "\uE000", lines = "") =>
        `${mark}${nonce}:${kept.push(text.replaceAll(tablePrefix, "")) - 1}${lines}\uE001`;
    const styleSource = (css: string) => {
        if (!css.includes("{{")) return keep(css, "\uE002");
        const mark = (part: string, i: number) => {
            // The white space at both ends stays, because CBS trims it in a block. It also has to know of a line break
            // between them: a choice in one line has other rules.
            if (i % 2 === 0)
                return part.replace(/\S(?:[^]*\S)?/, (text) => keep(text, "\uE002", text.includes("\n") ? "\n" : ""));
            // The start, the middle and the end of a block give nothing, and a comment stays. Around a macro stand two
            // equal references.
            if (/^\{\{[#:/]/.test(part)) return part;
            const id = keep("", "\uE003");
            return id + part + id;
        };
        return splitCbs(css).map(mark).join("");
    };
    const source = (node: Node): string => {
        if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
        if (!(node instanceof Element)) return "";
        if (node.tagName === "STYLE") {
            return keep("<style >") + styleSource(node.textContent ?? "") + keep("</style>");
        }
        let start = `<${node.localName}`;
        let result = "";
        for (const name of ["style", "class", "href"]) {
            const value = node.getAttribute(name);
            if (value === null) continue;
            result += keep(`${start} ${name}="`) + (name === "style" ? styleSource(value) : value);
            start = '"';
        }
        result += keep(start + ">");
        if (["br", "hr", "img"].includes(node.localName)) return result;
        return result + Array.from(node.childNodes, source).join("") + keep(`</${node.localName}>`);
    };
    const text = evaluate(Array.from(template.content.childNodes, source).join(""));
    const reference = `${nonce}:(\\d+)\\n?\uE001`;
    // A loop can repeat a long template sheet with a short reference. Bound the expanded result too.
    let length = text.length;
    for (const [, index] of text.matchAll(new RegExp(reference, "g"))) {
        length += kept[Number(index)]?.length ?? 0;
        if (length > limits.maxWork) throw new CbsLimitError("work", limits);
    }
    const own = [...styles];
    let judged: Set<string | undefined> | undefined;
    const isJudged = (address: string) =>
        (judged ??= new Set(own.flatMap(judgedCssAddresses).map(({ key }) => key))).has(address);
    const finishStyle = (pieces: string[], sheet: boolean) => {
        const parts = [""];
        for (let i = 0; i < pieces.length; i += 3) {
            // Beside the references and what the macros gave, only the template's white space is left, and the tags of
            // blocks that CBS does not know, such as an else in an `{{#if}}`.
            for (const left of pieces[i].match(/\s+|\{\{[^]*\}\}/g) ?? []) {
                if (left.trim()) parts.push(left, "");
                else parts[parts.length - 1] += left;
            }
            const [, mark, index, value, , end] = pieces.slice(i, i + 6);
            if (mark === "\uE002") parts[parts.length - 1] += kept[Number(index)] ?? "";
            if (mark !== "\uE003") continue;
            // A function with CSS of its own gives more than a value.
            if (index !== end) return "";
            parts.push(value, "");
            i += 3;
        }
        if (parts.length === 1 && styles.has(parts[0])) return parts[0];
        const finished = closeCssAddresses(fillCss(parts, sheet), isJudged);
        styles.add(finished);
        return finished;
    };
    let tag = "";
    const drawn = text.split(new RegExp(`\uE000${reference}`)).map((part, i) => {
        if (i % 2) return (tag = kept[Number(part)] ?? "");
        const pieces = part.split(new RegExp(`([\uE002\uE003])${reference}`));
        if (tag === "<style >") return finishStyle(pieces, true);
        if (tag.endsWith(' style="')) return escapeHtml(finishStyle(pieces, false));
        // A style that CBS has cut out of its tag leaves no CSS behind.
        return escapeHtml(showCbs(pieces.filter((_, i) => i % 3 === 0).join("")));
    });
    const finished = drawn.join("");
    if (finished.length > limits.maxWork) throw new CbsLimitError("work", limits);
    return finished;
}
