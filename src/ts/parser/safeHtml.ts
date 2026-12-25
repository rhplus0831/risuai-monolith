import DOMPurify from "dompurify";
import escapeHtml from "lodash/escape";
import { v4 as uuidv4 } from "uuid";
import { isCbsPlainText } from "../../../shared/cbs/evaluator.ts";
import { CbsLimitError, type CbsLimits } from "../../../shared/cbs/limits.ts";
import { closeRemoteMedia, type MayLoad } from "./remoteMedia";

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

/**
 * The CSS of a GUI template: every style sheet and `style=` in its text, also where no browser takes it for one. The
 * device that judges a plugin's save is not the only one that draws it, and browsers read `noscript` or `select`
 * differently.
 */
export function guiHtmlStyles(html: string): string[] {
    const text = html.replace(/\r\n?/g, "\n");
    const tag = /<style(?=((?:[\t\n\f /](?:"[^"]*"|'[^']*'|[^"'<>])*)?>))/gi;
    const sheets = text.split(/<\/style(?=[\t\n\f />])/i).flatMap((part) => {
        // A comment can name the tag before a sheet or in it. Without a limit a text full of tags would take very long.
        const tags = Array.from(part.matchAll(tag)).slice(0, 10);
        return tags.map(({ index, 0: name, 1: rest }) => part.slice(index + name.length + rest.length));
    });
    const attribute = /[\t\n\f /"'](style[\t\n\f ]*=[\t\n\f ]*(?:(?=("[^"]*"|'[^']*'))|[^\t\n\f >"'][^\t\n\f >]*))/gi;
    const holders = Array.from(text.matchAll(attribute), ([, style, value = ""]) => `<p ${style}${value}>`).join("");
    const decoded = new DOMParser().parseFromString(holders, "text/html").querySelectorAll("p");
    const styles = [...sheets, ...Array.from(decoded, (element) => element.getAttribute("style") ?? "")];
    // `parseGuiHtml` leaves out a style with CBS in it.
    return isCbsPlainText(html) ? styles : styles.filter((css) => !/\{[#{]/.test(css));
}

/**
 * The body to draw for the GUI template `html`, which CBS has made into `finished`. It gets no CSS but that of
 * `guiHtmlStyles`: CBS can leave out a part of a tag, and then a text or a comment behind it becomes a style.
 */
export function drawnGuiHtml(finished: string, html: string): HTMLElement {
    const page = new DOMParser().parseFromString(finished, "text/html");
    const styles = new Set(guiHtmlStyles(html));
    for (const element of page.querySelectorAll("style, [style]")) {
        // Only a sheet in HTML is drawn as one, not the text of a sheet in an SVG.
        if (element.tagName === "STYLE" && !styles.has(element.innerHTML)) element.textContent = "";
        if (!styles.has(element.getAttribute("style") ?? "")) element.removeAttribute("style");
    }
    return page.body;
}

/**
 * Only the owner's GUI template contributes markup. Keep its tags as opaque references through a
 * single CBS evaluation so blocks can still select and repeat elements. Escape the finished text
 * once, including nested calls and loop slots, before restoring the references from this parse.
 */
export function parseGuiHtml(html: string, evaluate: (text: string) => string, limits: CbsLimits): string {
    if (html.length > limits.maxWork) throw new CbsLimitError("work", limits);
    const template = document.createElement("template");
    const nonce = uuidv4();
    // Expand legacy names before parsing. Temporarily use ordinary elements for tables because HTML
    // moves text such as the condition around a row out of a table before CBS can evaluate it.
    const tablePrefix = `gui-${nonce}-`;
    template.innerHTML = html
        .replace(/<(user|char|bot)>/gi, "{{$1}}")
        .replace(/<(\/?)(table|thead|tbody|tfoot|tr|td|th|caption|colgroup)(?=[\s/>])/gi, `<$1${tablePrefix}$2`);
    const markup: string[] = [];
    const keep = (tag: string) => `\uE000${nonce}:${markup.push(tag) - 1}\uE001`;
    const source = (node: Node): string => {
        if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
        if (!(node instanceof Element)) return "";
        // The GUI renders styles directly. Only literal owner CSS belongs here, even inside a style attribute.
        if (node.localName === "style") {
            return /\{[#{]/.test(node.textContent ?? "") ? "" : keep(node.outerHTML);
        }
        let start = `<${node.localName}`;
        const style = node.getAttribute("style");
        if (style && !/\{[#{]/.test(style)) start += ` style="${escapeHtml(style)}"`;
        let result = "";
        for (const name of ["class", "href"]) {
            const value = node.getAttribute(name);
            if (value === null) continue;
            result += keep(`${start} ${name}="`) + value;
            start = '"';
        }
        result += keep(start + ">");
        if (["br", "hr", "img"].includes(node.localName)) return result;
        return result + Array.from(node.childNodes, source).join("") + keep(`</${node.localName}>`);
    };
    const text = evaluate(Array.from(template.content.childNodes, source).join(""));
    const escaped = escapeHtml(text);
    // A loop can repeat a long template sheet with a short reference. Bound the expanded result too.
    let length = escaped.length;
    return escaped.replace(new RegExp(`\uE000${nonce}:(\\d+)\uE001`, "g"), (token, index: string) => {
        const tag = markup[Number(index)] ?? "";
        length += tag.length - token.length;
        if (length > limits.maxWork) throw new CbsLimitError("work", limits);
        return tag.replaceAll(tablePrefix, "");
    });
}
