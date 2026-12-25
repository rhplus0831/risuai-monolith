import DOMPurify from "dompurify";
import escapeHtml from "lodash/escape";
import { v4 as uuidv4 } from "uuid";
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
