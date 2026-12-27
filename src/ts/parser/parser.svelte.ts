import { classifyCssImport } from "../../../shared/cssImportPolicy.ts";
import {
    collectBlockedCssImports,
    currentCssImportHosts,
    onCssImportPolicyChange,
    recordBlockedCssImport,
} from "./cssImportTrust.svelte";
import { assetLookupName, boundedDistance } from "./assetSearch";
import type { ChatStyle } from "./chatStyles";
import { type ClosedSheets, closeRemoteMedia, type MayLoad } from "./remoteMedia";
import { loadsUnasked } from "./remoteMediaTrust.svelte";
import { parseGuiHtml, sanitizeExportHtml } from "./safeHtml";
import { untrack } from "svelte";
import { type AnyClientCharacter, type ClientCharacter, characterList } from "../storage/characterStore.svelte";
import {
    effectiveCharacter,
    effectiveCharacterState,
    isVersionSnapshotList,
} from "../storage/characterVersions.svelte";
import {
    chatCoordinates,
    chatHasUnackedWork,
    chatInstallVersion,
    chatOwnerToken,
    findChat,
    isChatGenerating,
    isChatStreamedHere,
    type ChatRef,
    chatWindow,
    ensureFullChatLoaded,
    currentChatRef,
} from "../storage/chatStore.svelte";
import { chatDisplayIds } from "../storage/chatBinding.svelte";
import { isFrozenAssetList, isRecordWrapper, wrapperFieldStamp } from "../storage/records.svelte";
import {
    isForwardedPresetRoot,
    scopedPresetRoot,
    readSettingsRoot,
    settings,
    type SettingsRootKey,
} from "../storage/settingsViews.svelte";
import DOMPurify from "dompurify";
import markdownit, { type MarkdownIt } from "markdown-it";
import { appVer, type character, type customscript } from "../storage/database.svelte";
import { CurrentTriggerIdStore, SafeModeStore } from "../stores.svelte";
import { getDirectAssetSrc, getFileSrc } from "../globalApi.svelte";
import {
    getChatVar,
    getChatVarOf,
    setChatVar,
    setChatVarOf,
    getGlobalChatVar,
    getGlobalChatVarOf,
} from "./chatVar.svelte";
import { type CapturedTransform, captureTransform, serverProcessScript } from "./transformClient";
import { readRenderIO } from "./renderErrors";
import { get } from "svelte/store";
import { selectedIndex } from "../storage/selection.svelte";
import css, { type CssAtRuleAST, type CssDeclarationAST, type CssCommentAST } from "@adobe/css-tools";
import { calcString } from "../process/infunctions";
import { calcString as calcStringWith } from "../../../shared/cbs/calc.ts";
import { findCharacterbyId, getPersonaPrompt, getUserIcon, getUserName, pickHashRand, replaceAsync } from "../util";
import { PluginTargetGoneError } from "../plugins/apiV3/pluginContext";
import { getInlayMedia, getInlayObjectUrl } from "../process/files/inlays";
import { getModuleAssets, getModuleLorebooks, getModules } from "../process/modules";
import type { DeepReadonly } from "../../../shared/readonly.ts";
import { language } from "src/lang";
import { getModelInfo } from "../model/modellist";
import {
    createCbsEvaluator,
    isCbsPlainText,
    risuUnescape,
    type CbsEvaluator,
    type CbsHost,
    type CbsParseArg,
} from "../../../shared/cbs/evaluator.ts";
import { isCbsHistoryFree } from "../../../shared/cbs/historyProof.ts";
import { CbsLimitError, DEFAULT_CBS_MAX_WORK, type CbsLimits } from "../../../shared/cbs/limits.ts";
import type { CbsConditions, CbsDatabase } from "../../../shared/cbs/types.ts";
import { maxContextOverrideOf } from "../../../shared/sections.ts";
import { assetExtension, assetMimeType } from "../../../shared/assetMime.ts";
import cssSelectorParser from "postcss-selector-parser";
import {
    checkCssStatementStrings,
    confineCss,
    hasCssImageUrlValue,
    replaceStyleBlocks,
    withoutBackgroundUrls,
} from "./chatStyleSyntax";

/**
 * The tab's CBS host and its message renderer.
 *
 * - `risuChatParser` is the shared evaluator (`shared/cbs/evaluator.ts`) with the client host (`clientCbsHost`):
 *   the live records through `cbsDatabase`, the selected character (untracked), `CurrentTriggerIdStore`, `window`
 *   for the viewport, `navigator.language` and `CLIENT_CBS_LIMITS`. A parse for a chat pinned to a character
 *   version sees that chat's owner under its snapshot's card (`withParseOwner`), as the server's job database
 *   has it. One evaluator serves the tab. A parse for a chat with display ids gets a scoped one
 *   (`risuChatParserScoped`, the 16 last-created scopes kept in creation order). Each evaluator has its own budget.
 * - A parse that reaches its budget throws `CbsLimitError` to its caller. `risuChatParserForDisplay` turns it into
 *   the limit message; style restoration (`decodeStyleContent`) turns it, like any failure of a style's CBS or CSS
 *   parse, into its CSS error fallback. Successful CSS scoping is cached by the exact text after CBS evaluation.
 * - `ParseMarkdown` renders a message body; `trimMarkdown` (and `trimMarkdownSharingStyles` for a chat row whose
 *   styles are shared, `chatStyles.ts`) sanitizes it. Style tags in any case, with their attributes, travel
 *   hex-encoded as `<risu-style>` through Markdown and the sanitizer. Both trim functions scope every style in
 *   the sanitized tree, including ordinary styles the encoder did not recognize, and retain sanitized attributes.
 * - The DOMPurify hooks below apply to every `DOMPurify.sanitize` in the tab once this module is loaded, among
 *   them: an `iframe` other than a YouTube embed is removed; classes get the `x-risu-` prefix (`hljs*` and
 *   already-prefixed ones excepted); an `href` other than `http(s)://` is emptied, as is a drawing's link.
 */

const markdownItOptions = {
    html: true,
    breaks: true,
    linkify: false,
    typographer: true,
    quotes: "\u{E9b0}\u{E9b1}\u{E9b2}\u{E9b3}", //placeholder characters to convert to real quotes
};

const md = markdownit(markdownItOptions);
const mdHighlight = markdownit({
    highlight: function (str, lang) {
        if (lang) {
            return `<pre-hljs-placeholder lang="${lang}">` + str + "</pre-hljs-placeholder>";
        }
        return "";
    },
    ...markdownItOptions,
});

md.disable(["code"]);
mdHighlight.disable(["code"]);

DOMPurify.addHook("uponSanitizeElement", (node: HTMLElement, data) => {
    if (data.tagName === "iframe") {
        const src = node.getAttribute("src") || "";
        if (!src.startsWith("https://www.youtube.com/embed/")) {
            return node.parentNode.removeChild(node);
        }
    }
    if (data.tagName === "img") {
        // Hide external images when hideAllImages is enabled
        if (settings.ui.hideAllImages) {
            const src = node.getAttribute("src") || "";
            // Replace with placeholder if it's an external/loaded image
            if (src && !src.startsWith("data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP")) {
                node.setAttribute("src", "/none.webp");
                node.setAttribute("alt", "?");
            }
            return;
        }

        const loading = node.getAttribute("loading");
        if (!loading) {
            node.setAttribute("loading", "lazy");
        }
        const decoding = node.getAttribute("decoding");
        if (!decoding) {
            node.setAttribute("decoding", "async");
        }
    }
});

/** Returns true when the attribute was handled for `hideAllImages` and needs no further processing. */
function hideAttributeImage(node: Element, data: { attrName: string; attrValue: string; keepAttr: boolean }) {
    const tagName = node.nodeName.toLowerCase();
    switch (data.attrName) {
        case "srcset":
        case "imagesrcset":
            // A srcset candidate always overrides a replaced src.
            data.keepAttr = false;
            return true;
        case "poster":
        case "background":
            data.attrValue = "";
            data.keepAttr = false;
            return true;
        case "href":
        case "xlink:href":
            if (tagName === "image" || tagName === "feimage") {
                data.attrValue = "";
                data.keepAttr = false;
                return true;
            }
            return false;
    }
    return false;
}

DOMPurify.addHook("uponSanitizeAttribute", (node, data) => {
    if (settings.ui.hideAllImages && hideAttributeImage(node, data)) {
        return;
    }
    switch (data.attrName) {
        case "style": {
            if (settings.ui.hideAllImages && data.attrValue) {
                data.attrValue = withoutBackgroundUrls(data.attrValue);
            }
            break;
        }
        case "class": {
            if (data.attrValue) {
                data.attrValue = data.attrValue
                    .split(/[\t\n\f\r ]+/)
                    .filter(Boolean)
                    .map((token) =>
                        token.startsWith("hljs") || token.startsWith("x-risu-") ? token : "x-risu-" + token,
                    )
                    .join(" ");
            }
            break;
        }
        case "xlink:href":
        case "href": {
            // Of a drawing's elements only `a` links with it. The others name a part of the drawing or an image.
            if (data.attrName === "xlink:href" && node.nodeName !== "a") break;
            if (data.attrValue.startsWith("http://") || data.attrValue.startsWith("https://")) {
                // Anew and last: one that the card wrote before the address is checked after this, and dropped.
                node.removeAttribute("target");
                node.setAttribute("target", "_blank");
                node.setAttribute("rel", "noopener noreferrer");
                break;
            }
            data.attrValue = "";
            break;
        }
        case "rel": {
            data.attrValue = "noopener noreferrer";
            break;
        }
    }
});

DOMPurify.addHook("uponSanitizeAttribute", (node, data) => {
    if (["IMG", "SOURCE", "VIDEO", "AUDIO", "STYLE"].includes(node.nodeName) && data.attrName === "src") {
        if (data.attrValue.startsWith("blob:")) {
            data.forceKeepAttr = true;
        }
    }
});

export { risuUnescape };

let katex = $state.raw<typeof import("katex").default>();
let katexLoad: Promise<void> | undefined;
let highlightLoad: Promise<typeof import("highlight.js/lib/core").default> | undefined;

function loadMath(data: string) {
    if (katex || !data.includes("$$")) return;
    return (katexLoad ??= import("katex")
        .then((module) => {
            katex = module.default;
        })
        .catch((error: unknown) => {
            katexLoad = undefined;
            console.error("KaTeX load error:", error);
        }));
}

function loadHighlight() {
    return (highlightLoad ??= Promise.all([
        import("highlight.js/lib/core"),
        import("highlight.js/styles/atom-one-dark.min.css"),
    ])
        .then(([module]) => module.default)
        .catch((error: unknown) => {
            highlightLoad = undefined;
            throw error;
        }));
}

const MAX_MATH_BLOCKS = 64;
const MAX_FORMULA_LENGTH = 2048;
const MATH_SOURCE_BUDGET = 8192;
const MAX_MACRO_EXPANSIONS = 16;
const definesMathMacro = /\\(?:[egx]?def|(?:re)?newcommand|providecommand|(?:future)?let)(?![a-zA-Z@])/;

/**
 * markdown-it with curly quotes in the input made straight and typographer quotes rendered as the quote set
 * (`customQuotes`), wrapped in `<mark risu-mark>` for styling unless `unformatQuotes`. `$$...$$` becomes KaTeX
 * MathML first and stays in the Markdown source when it exceeds the render budget or KaTeX fails.
 */
function renderMarkdown(md: MarkdownIt, data: string, metadata?: MarkdownRenderMetadata, inline = false) {
    let quotes = ["“", "”", "‘", "’"];
    if (settings.ui.customQuotes) {
        quotes = settings.ui.customQuotesData ?? quotes;
    }
    if (data.includes("$$") && !katex) void loadMath(data);
    let mathBlocks = 0;
    let mathBudget = MATH_SOURCE_BUDGET;
    data = data.replace(/\$\$(.*?)\$\$/gs, (match: string, content: string) => {
        if (!katex) {
            if (metadata) metadata.reusable = false;
            return match;
        }
        if (mathBlocks >= MAX_MATH_BLOCKS || content.length > MAX_FORMULA_LENGTH) return match;
        // KaTeX counts expansions, not the tokens each one produces. Charge a definition for copying
        // the whole formula on every expansion. Substituted arguments can outgrow even that estimate.
        const definesMacro = definesMathMacro.test(content);
        if (definesMacro && content.includes("#")) return match;
        const cost = content.length * (definesMacro ? MAX_MACRO_EXPANSIONS : 1);
        if (cost > mathBudget) return match;
        mathBudget -= cost;
        mathBlocks++;
        try {
            content = content
                .replace(/\uE9b8/gu, "{")
                .replace(/\uE9b9/gu, "}")
                .replace(/\uE9ba/gu, "(")
                .replace(/\uE9bb/gu, ")");
            const rendered = katex.renderToString(content, {
                displayMode: false,
                maxExpand: definesMacro ? MAX_MACRO_EXPANSIONS : 128,
                throwOnError: true,
                output: "mathml",
            });
            return rendered;
        } catch (error) {
            if (metadata) metadata.reusable = false;
            console.error("KaTeX render error:", error);
            return match;
        }
    });
    let text = risuUnescape(md[inline ? "renderInline" : "render"](data.replace(/“|”/g, '"').replace(/‘|’/g, "'")));

    if (settings.ui.unformatQuotes) {
        text = text.replace(/\uE9b0/gu, quotes[0]).replace(/\uE9b1/gu, quotes[1]);
        text = text.replace(/\uE9b2/gu, quotes[2]).replace(/\uE9b3/gu, quotes[3]);
    } else if (settings.ui.blockquoteStyling) {
        text = text
            .replace(/\uE9b0(.+?)\uE9b1/gmu, (full, content) => {
                content = content
                    .replace(/\uE9b2/gu, '<mark risu-mark="quote1">' + quotes[2])
                    .replace(/\uE9b3/gu, quotes[3] + "</mark>");
                return `<br><br><mark risu-mark="blockquote2">${quotes[0]}${content}${quotes[1]}</mark><br><br>`;
            })
            .replace(/\uE9b2(.+?)\uE9b3/gmu, (full, content) => {
                return `<br><br><mark risu-mark="blockquote1">${quotes[2]}${content}${quotes[3]}</mark><br><br>`;
            });

        //clean up any unmatched quote marks
        text = text.replace(/\uE9b0/gu, quotes[0]).replace(/\uE9b1/gu, quotes[1]);
        text = text.replace(/\uE9b2/gu, quotes[2]).replace(/\uE9b3/gu, quotes[3]);
    } else {
        text = text
            .replace(/\uE9b0/gu, '<mark risu-mark="quote2">' + quotes[0])
            .replace(/\uE9b1/gu, quotes[1] + "</mark>");
        text = text
            .replace(/\uE9b2/gu, '<mark risu-mark="quote1">' + quotes[2])
            .replace(/\uE9b3/gu, quotes[3] + "</mark>");
    }

    return text;
}

/**
 * `renderMarkdown` with fenced code highlighted by highlight.js, each language loaded on first use; an unknown
 * language is escaped plain code, `risuerror` an error box, and a block that fails to highlight stays a placeholder.
 * The body of a `{{codeblock::lang::code}}` placeholder skips Markdown (`renderCarryingCode`) and shows its code
 * escaped once, as plain code when highlighting fails.
 * Checks the render signal before each fence and after each language import; cancellation propagates to the caller.
 */
const fenceHighlights = new Map<string, string>();
let fenceHighlightBytes = 0;
function cacheFence(key: string, html: string) {
    const bytes = 2 * (key.length + html.length);
    if (bytes > 4 * 1024 * 1024) return;
    while (fenceHighlights.size >= 256 || fenceHighlightBytes + bytes > 4 * 1024 * 1024) {
        const first = fenceHighlights.keys().next().value!;
        fenceHighlightBytes -= 2 * (first.length + fenceHighlights.get(first)!.length);
        fenceHighlights.delete(first);
    }
    fenceHighlights.set(key, html);
    fenceHighlightBytes += bytes;
}

/** A missing closing marker rules out every later opener too. Only tool calls require a nonempty body. */
function* markedBodies(text: string, opening: RegExp, closing: string, minBodyLength = 0) {
    for (let match; (match = opening.exec(text));) {
        const from = opening.lastIndex;
        const to = text.indexOf(closing, from + minBodyLength);
        if (to === -1) return;
        opening.lastIndex = to + closing.length;
        yield { match, body: text.slice(from, to), end: opening.lastIndex };
    }
}

const HLJS_CLOSING = "</pre-hljs-placeholder>";
const hljsOpening = () => /<pre-hljs-placeholder lang="([^"\r\n]+)">/g;
const CARRIED_RENDER_ATTEMPTS = 3;

/** A `{{codeblock::lang::code}}` placeholder of the Markdown source, `body` as the registry escaped the code. */
type CarriedCode = { id: string; from: number; to: number; lang: string; body: string };

const codeBodyEntities: Record<string, string> = { lt: "<", gt: ">", quot: '"', "#39": "'" };
/**
 * The code of a `codeblock` body: the registry's escapes undone in one pass, so entity text in the code stays text,
 * then the private-use escapes. U+E9BC and U+E9BD become `<` and `>` here, where `risuUnescape` would make entities
 * that the block escapes again.
 */
function decodeCodeBody(body: string) {
    const code = body
        .replace(
            /&(?:(amp;)(?=(?:amp;)*(?:lt|gt|quot|#39);)|(lt|gt|quot|#39);)/g,
            (_, amp: string | undefined, entity: string) => (amp ? "&" : codeBodyEntities[entity]),
        )
        .replace(/[\uE9bc\uE9bd]/g, (escaped) => (escaped === "\uE9bc" ? "<" : ">"));
    return risuUnescape(code);
}

/** The opener nearest a closing tag owns it: an earlier one is literal text, such as a tag named in inline code. */
function findCodePlaceholders(data: string, prefix: string) {
    const found: CarriedCode[] = [];
    const nested = hljsOpening();
    for (const { match, body, end } of markedBodies(data, hljsOpening(), HLJS_CLOSING)) {
        const bodyAt = end - HLJS_CLOSING.length - body.length;
        let lang = match[1];
        let from = match.index;
        let bodyFrom = 0;
        nested.lastIndex = 0;
        for (let inner; (inner = nested.exec(body));) {
            lang = inner[1];
            from = bodyAt + inner.index;
            bodyFrom = nested.lastIndex;
        }
        found.push({ id: prefix + found.length, from, to: end, lang, body: body.slice(bodyFrom) });
    }
    return found;
}

/**
 * `renderMarkdown` for highlighting, with each `{{codeblock::lang::code}}` body, evaluated now or stored earlier,
 * kept out of Markdown: KaTeX, quote conversion, `breaks`, emphasis and block parsing would rewrite the code. The
 * source carries an empty placeholder whose `lang` is an id absent from the text, and `carried` maps the id to the
 * block. A carried placeholder that does not come out as an element of its own was literal text (inside a fence,
 * inline code or a formula): the source is rendered again with it as written, a bounded number of times, then with
 * nothing carried. So no id reaches the output.
 */
function renderCarryingCode(data: string, metadata?: MarkdownRenderMetadata) {
    const carried = new Map<string, CarriedCode>();
    if (!data.includes(HLJS_CLOSING)) return { rendered: renderMarkdown(mdHighlight, data, metadata), carried };
    let prefix: string;
    do {
        prefix = `c${Math.random().toString(36).slice(2)}-`;
    } while (data.includes(prefix));
    let keep = findCodePlaceholders(data, prefix);
    for (let attempt = 0; keep.length > 0 && attempt < CARRIED_RENDER_ATTEMPTS; attempt++) {
        let source = "";
        let from = 0;
        for (const block of keep) {
            source += data.slice(from, block.from) + `<pre-hljs-placeholder lang="${block.id}">` + HLJS_CLOSING;
            from = block.to;
        }
        const rendered = renderMarkdown(mdHighlight, source + data.slice(from), metadata);
        const ids = new Set(keep.map((block) => block.id));
        const live = new Set<string>();
        let shown = 0;
        for (const { match, body } of markedBodies(rendered, hljsOpening(), HLJS_CLOSING)) {
            if (body === "" && ids.has(match[1])) {
                live.add(match[1]);
                shown++;
            }
        }
        let traces = 0;
        for (let at = rendered.indexOf(prefix); at !== -1; at = rendered.indexOf(prefix, at + prefix.length)) traces++;
        if (live.size === keep.length && shown === traces) {
            for (const block of keep) carried.set(block.id, block);
            return { rendered, carried };
        }
        keep = live.size === keep.length ? [] : keep.filter((block) => live.has(block.id));
    }
    return { rendered: renderMarkdown(mdHighlight, data, metadata), carried };
}

async function renderHighlightableMarkdown(data: string, signal?: AbortSignal, metadata?: MarkdownRenderMetadata) {
    const math = loadMath(data);
    if (math) await math;
    if (metadata && data.includes("$$") && !katex) metadata.reusable = false;
    signal?.throwIfAborted();
    const { rendered, carried } = renderCarryingCode(data, metadata);
    const opening = hljsOpening();
    const replacements = new Map<string, string>();
    let output = "";
    let from = 0;
    for (const { match, body, end } of markedBodies(rendered, opening, HLJS_CLOSING)) {
        output += rendered.slice(from, match.index);
        from = end;
        const block = carried.get(match[1]);
        // A carried block is keyed by its language and body, never by its id; no placeholder text starts with NUL.
        const placeholder = block
            ? `\0${block.lang.length}\0${block.lang}${block.body}`
            : rendered.slice(match.index, end);
        const key = language.error + "\0" + placeholder;
        const cached = replacements.get(placeholder) ?? fenceHighlights.get(key);
        if (cached !== undefined) {
            output += cached;
            continue;
        }
        signal?.throwIfAborted();
        const code = block ? decodeCodeBody(block.body) : body;
        try {
            const hljs = await loadHighlight();
            signal?.throwIfAborted();
            let lang = block ? block.lang : match[1];
            //import language if not already loaded
            //we do not refactor this to a function because we want to keep vite to only import the languages that are needed
            let languageModule: typeof import("highlight.js/lib/languages/*") | null = null;
            let fileExt = "";

            switch (lang) {
                case "bash": {
                    fileExt = "sh";
                    lang = "bash";
                    if (!hljs.getLanguage("bash")) {
                        languageModule = await import("highlight.js/lib/languages/bash");
                    }
                    break;
                }
                case "c":
                case "cpp": {
                    fileExt = lang;
                    lang = "cpp";
                    if (!hljs.getLanguage("cpp")) {
                        languageModule = await import("highlight.js/lib/languages/cpp");
                    }
                    break;
                }
                case "cs":
                case "csharp": {
                    fileExt = "cs";
                    lang = "csharp";
                    if (!hljs.getLanguage("csharp")) {
                        languageModule = await import("highlight.js/lib/languages/csharp");
                    }
                    break;
                }
                case "css": {
                    fileExt = "css";
                    lang = "css";
                    if (!hljs.getLanguage("css")) {
                        languageModule = await import("highlight.js/lib/languages/css");
                    }
                    break;
                }
                case "dart": {
                    fileExt = "dart";
                    lang = "dart";
                    if (!hljs.getLanguage("dart")) {
                        languageModule = await import("highlight.js/lib/languages/dart");
                    }
                    break;
                }
                case "html":
                case "svg":
                case "xml": {
                    fileExt = lang;
                    lang = "xml";
                    if (!hljs.getLanguage("xml")) {
                        languageModule = await import("highlight.js/lib/languages/xml");
                    }
                    break;
                }
                case "java": {
                    fileExt = "java";
                    lang = "java";
                    if (!hljs.getLanguage("java")) {
                        languageModule = await import("highlight.js/lib/languages/java");
                    }
                    break;
                }
                case "js":
                case "jsx":
                case "javascript": {
                    fileExt = "js";
                    lang = "javascript";
                    if (!hljs.getLanguage("javascript")) {
                        languageModule = await import("highlight.js/lib/languages/javascript");
                    }
                    break;
                }
                case "json": {
                    fileExt = "json";
                    lang = "json";
                    if (!hljs.getLanguage("json")) {
                        languageModule = await import("highlight.js/lib/languages/json");
                    }
                    break;
                }
                case "lua": {
                    fileExt = "lua";
                    lang = "lua";
                    if (!hljs.getLanguage("lua")) {
                        languageModule = await import("highlight.js/lib/languages/lua");
                    }
                    break;
                }
                case "markdown":
                case "md": {
                    fileExt = "md";
                    lang = "markdown";
                    if (!hljs.getLanguage("markdown")) {
                        languageModule = await import("highlight.js/lib/languages/markdown");
                    }
                    break;
                }
                case "py":
                case "python": {
                    fileExt = "py";
                    lang = "python";
                    if (!hljs.getLanguage("python")) {
                        languageModule = await import("highlight.js/lib/languages/python");
                    }
                    break;
                }
                case "rust": {
                    fileExt = "rs";
                    lang = "rust";
                    if (!hljs.getLanguage("rust")) {
                        languageModule = await import("highlight.js/lib/languages/rust");
                    }
                    break;
                }
                case "shell": {
                    fileExt = "sh";
                    lang = "shell";
                    if (!hljs.getLanguage("shell")) {
                        languageModule = await import("highlight.js/lib/languages/shell");
                    }
                    break;
                }
                case "ts":
                case "tsx":
                case "typescript": {
                    fileExt = "ts";
                    lang = "typescript";
                    if (!hljs.getLanguage("typescript")) {
                        languageModule = await import("highlight.js/lib/languages/typescript");
                    }
                    break;
                }
                case "txt":
                case "vtt": {
                    fileExt = lang;
                    lang = "plaintext";
                    if (!hljs.getLanguage("plaintext")) {
                        languageModule = await import("highlight.js/lib/languages/plaintext");
                    }
                    break;
                }
                case "yaml": {
                    fileExt = "yml";
                    lang = "yaml";
                    if (!hljs.getLanguage("yaml")) {
                        languageModule = await import("highlight.js/lib/languages/yaml");
                    }
                    break;
                }
                case "risuerror": {
                    lang = "error";
                    fileExt = "error";
                    break;
                }
                default: {
                    lang = "none";
                    fileExt = "none";
                }
            }
            signal?.throwIfAborted();
            if (languageModule) {
                hljs.registerLanguage(lang, languageModule.default);
            }
            if (lang === "none") {
                replacements.set(placeholder, `<pre><code>${md.utils.escapeHtml(code)}</code></pre>`);
            } else if (lang === "error") {
                replacements.set(
                    placeholder,
                    `<div class="risu-error"><h1>${language.error}</h1>${md.utils.escapeHtml(code)}</div>`,
                );
            } else {
                const highlighted = hljs.highlight(code, {
                    language: lang,
                    ignoreIllegals: true,
                }).value;
                replacements.set(
                    placeholder,
                    `<pre class="hljs" x-hl-lang="${fileExt}"><code>${highlighted}</code></pre>`,
                );
            }
            const html = replacements.get(placeholder);
            if (html !== undefined) cacheFence(key, html);
        } catch (error) {
            if (signal?.aborted) throw error;
            if (metadata) metadata.reusable = false;
            // The sanitizer would empty a carried placeholder, so it falls back to its plain code.
            replacements.set(placeholder, block ? `<pre><code>${md.utils.escapeHtml(code)}</code></pre>` : placeholder);
        }
        output += replacements.get(placeholder)!;
    }
    signal?.throwIfAborted();
    return output + rendered.slice(from);
}

/** The asset macros `parseAdditionalAssets` expands, `{{type::name}}`; a global regex, so `exec` keeps state. */
export const assetRegex = /{{(raw|path|img|image|video|audio|bgm|bg|emotion|asset|video-img|source)::(.+?)}}/gms;

function getAssetSrc(assetArr: readonly (readonly string[])[], assetPaths: AssetPaths) {
    for (const asset of assetArr) {
        const key = assetLookupName(asset);
        if (key === null) continue;
        assetPaths[key] ??= {
            srcPaths: [],
            ext: asset[2],
        };
        if (assetPaths[key].ext === asset[2]) {
            assetPaths[key].srcPaths.push(asset[1]);
        }
    }
}

function getEmoSrc(emoArr: readonly (readonly string[])[], emoPaths: AssetPaths) {
    for (const emo of emoArr) {
        const key = assetLookupName(emo);
        if (key === null) continue;
        emoPaths[key] = {
            srcPaths: [emo[1]],
        };
    }
}

const FILE_SRC_CACHE_LIMIT = 2000;
const fileSrcCache = new Map<string, string>();

/** Controller loss invalidates parser URLs, including direct asset URLs that need the signing worker. */
export function invalidateFileSrcCache(): void {
    fileSrcCache.clear();
}

function readRenderFileSrc(path: string, signal?: AbortSignal, rejectFailedAssetReads = false) {
    return readRenderIO(
        () => (rejectFailedAssetReads ? getFileSrc(path, { rejectFailedReads: true }) : getFileSrc(path)),
        signal,
    );
}

async function getFileSrcCached(path: string, signal?: AbortSignal, rejectFailedAssetReads = false) {
    signal?.throwIfAborted();
    const cached = fileSrcCache.get(path);
    if (cached) {
        return cached;
    }
    const src = await readRenderFileSrc(path, signal, rejectFailedAssetReads);
    // The fallback cache owns blob URLs and refreshes their retention on each read.
    if (src.startsWith("blob:")) return src;
    fileSrcCache.set(path, src);
    if (fileSrcCache.size > FILE_SRC_CACHE_LIMIT) {
        fileSrcCache.delete(fileSrcCache.keys().next().value!);
    }
    return src;
}

type AssetPaths = {
    [key: string]: {
        srcPaths: string[];
        ext?: string;
    };
};

let assetsCache: AssetPaths | null = null;
let emoAssetsCache: AssetPaths | null = null;

/** A character asset prepared for `getClosestMatch`: its lower-cased name and `trimmer` of it. */
type FuzzyAsset = { trimmed: string; path: string; ext: string };
/** The closest asset to one trimmed reference and its distance; null when there is no asset. */
type FuzzyMatch = { path: string; ext: string; dist: number } | null;
type FuzzyIndex = {
    assets: FuzzyAsset[];
    /** Trimmed name -> the first asset with it: a distance-0 match without the scan. */
    exact: Map<string, FuzzyAsset>;
    /** Long names can produce negative Int16 distances; they preclude the distance-1 early stop. */
    hasLegacyOverflow: boolean;
    /** A hit is globally closest; a miss is reusable only at a cutoff no greater than this one. */
    results: Map<string, { match: FuzzyMatch; cutoff: number }>;
};

type AssetTuples = readonly (readonly [string, string, string])[];

/** `getClosestMatch`'s index of one asset list, built again when the list or an asset in it changes. */
class FuzzyIndexSource {
    #assets: AssetTuples;
    readonly index: FuzzyIndex = $derived.by(() => buildFuzzyIndex(this.#assets));

    constructor(assets: AssetTuples) {
        this.#assets = assets;
    }
}

/**
 * The index source per character record's asset list (the list keeps its wrapper). The module root
 * below creates each one: a derived stops updating once the effect it was created in is destroyed,
 * and it keeps the component context it was created in, so a rendering message must not own it.
 */
const fuzzyIndexes = new WeakMap<object, FuzzyIndexSource>();
/** The index of a record's frozen asset list (`isFrozenAssetList`): immutable, so built once per list. */
const frozenFuzzyIndexes = new WeakMap<object, FuzzyIndex>();
/**
 * Lists a lookup found without a source, with the index it built meanwhile (untracked) and the list's
 * `wrapperFieldStamp` then: the index is reused only while the stamp is unchanged and not null.
 */
let pendingFuzzyLists = new Map<object, { index: FuzzyIndex; stamp: number | null }>();
let pendingFuzzyVersion = $state(0);
/** Bumped once the pending lists have their sources; a lookup that found none reads it. */
let fuzzySourcesVersion = $state(0);
/** Clears a list's cached results past this many distinct references. */
const FUZZY_RESULT_LIMIT = 10000;

$effect.root(() => {
    $effect(() => {
        pendingFuzzyVersion;
        untrack(() => {
            if (pendingFuzzyLists.size === 0) {
                return;
            }
            for (const assets of pendingFuzzyLists.keys()) {
                if (!fuzzyIndexes.has(assets)) {
                    fuzzyIndexes.set(assets, new FuzzyIndexSource(assets as AssetTuples));
                }
            }
            pendingFuzzyLists = new Map();
            fuzzySourcesVersion++;
        });
    });
});

function copyAssetTuple(asset: readonly string[]): string[] {
    return Array.isArray(asset) ? [...asset] : [];
}

// Separate derived inputs keep a module edit from walking character assets, and a disabled
// module's edit from rebuilding either consumer. getModuleAssets preserves its value in that case.
const parserModuleAssets = $derived(getModuleAssets());
const parserCharacterAssets = $derived.by(() => {
    // The open chat's card: a chat pinned to a character version names its snapshot's assets.
    const char = effectiveCharacter();
    if (!char || char.type !== "character") return null;
    return {
        charAssets: (char.additionalAssets ?? []).map(copyAssetTuple),
        emoAssets: (char.emotionImages ?? []).map(copyAssetTuple),
    };
});
const parserAssetInputs = $derived.by(() => ({ character: parserCharacterAssets, modules: parserModuleAssets }));
let lastAssetInputs: typeof parserAssetInputs | undefined;

/**
 * Replaces the exact-name asset maps (names lower-cased; character and module assets in one map, where a repeated
 * name keeps only the paths with its first entry's extension; emotions in another, the last one per name).
 */
export function resetAssetsCache(
    charAssets: readonly (readonly string[])[],
    emoAssets: readonly (readonly string[])[],
    moduleAssets: readonly (readonly string[])[],
) {
    // An explicit reset (including moduleAssets = []) wins until the live inputs actually change.
    lastAssetInputs = untrack(() => parserAssetInputs);
    // Every name, including constructor and __proto__, must address only an imported entry.
    const assetPaths: AssetPaths = Object.create(null);
    const charEmoPaths: AssetPaths = Object.create(null);

    getAssetSrc(charAssets, assetPaths);
    getAssetSrc(moduleAssets, assetPaths);
    getEmoSrc(emoAssets, charEmoPaths);

    assetsCache = assetPaths;
    emoAssetsCache = charEmoPaths;
}

/**
 * Also read by a parse: tracked, and current even before the root effect has flushed. A change of the live
 * inputs (the selected character's assets and emotions, the enabled modules' assets) drops the maps, so the next
 * asset pass builds them again from those inputs; the character passed to that pass supplies them only while no
 * character is selected.
 */
function syncAssetsCache() {
    const inputs = parserAssetInputs;
    if (!Object.is(inputs, lastAssetInputs)) {
        lastAssetInputs = inputs;
        // Build the path maps on the next parse, once. An enable/disable only resolves the cheap
        // input key; it need not normalize every plain name while no rendered text needs a map.
        assetsCache = null;
        emoAssetsCache = null;
    }
    return inputs;
}

$effect.root(() => {
    $effect(() => {
        syncAssetsCache();
    });
});

const imageCBS = ["img", "image", "emotion", "asset", "bg", "raw", "path", "source"];
const videoExtensions = ["mp4", "webm", "avi", "m4p", "m4v"];

/**
 * The `type` attribute of a `<source>` that plays `path`. `format` is the one a card names beside the file, which an
 * import stores as png whatever it holds. A browser skips a source whose type is no sound or video, and finds out by
 * itself without one.
 */
function mediaSourceType(path: string, format = ""): string {
    const type = [format, assetExtension(path)].map(assetMimeType).find((mime) => /^(?:audio|video)\//.test(mime));
    return type ? ` type="${type}"` : "";
}

/**
 * Expands `assetRegex` macros. A name matches the exact-name maps first (`syncAssetsCache`; `emotion`: its own
 * map, no fallback), then, unless `legacyMediaFindings`, the closest asset of `char`'s own list
 * (`getClosestMatch`); no match, or an image macro under `hideAllImages`, expands to nothing, and `bg` expands
 * only in `back` mode. A name with several paths picks
 * one by `pickHashRand` of the absolute chat index and character, so paging keeps a message's pick. The index
 * is captured before the first await and shared by both asset passes (`-1` stays `-1`).
 * `{{source::char}}`/`{{source::user}}` read only the requested icons from `arg`.
 */
async function parseAdditionalAssets(
    data: string,
    char: simpleCharacterArgument | character | AnyClientCharacter,
    mode: "normal" | "back",
    /** Source icons resolved before the render's first await, shared by both asset passes. */
    arg: { ch: number; charIcon?: string; userIcon?: string },
    signal?: AbortSignal,
    rejectFailedAssetReads = false,
) {
    signal?.throwIfAborted();
    const assetWidthString =
        (settings.ui.assetWidth && settings.ui.assetWidth !== -1) || settings.ui.assetWidth === 0
            ? `max-width:${settings.ui.assetWidth}rem;`
            : "";

    const inputs = syncAssetsCache();
    if (!assetsCache || !emoAssetsCache) {
        resetAssetsCache(
            inputs.character?.charAssets ?? char.additionalAssets ?? [],
            inputs.character?.emoAssets ?? char.emotionImages ?? [],
            inputs.modules,
        );
    }

    const assetPaths = assetsCache;
    const emoPaths = emoAssetsCache;

    let needsSourceAccess = false;
    let cx: number | null = null;

    data = await replaceAsync(data, assetRegex, async (full: string, type: string, name: string) => {
        signal?.throwIfAborted();
        name = name.toLocaleLowerCase();

        // Skip image-related assets when hideAllImages is enabled
        // raw, path, and source are included as they supply URLs for src attributes or CSS url()s
        if (settings.ui.hideAllImages && imageCBS.includes(type)) {
            return ""; // Hide the image asset
        }

        if (type === "emotion") {
            const srcPath = emoPaths?.[name]?.srcPaths?.[0];
            const path = srcPath ? await getFileSrcCached(srcPath, signal, rejectFailedAssetReads) : null;
            signal?.throwIfAborted();
            if (!path) {
                return "";
            }
            return `<img src="${path}" alt="${path}" style="${assetWidthString} "/>`;
        }

        if (type === "source") {
            needsSourceAccess = true;
            switch (name) {
                case "char": {
                    return "\uE9b4CHAR\uE9b4";
                }
                case "user": {
                    return "\uE9b4USER\uE9b4";
                }
            }
        }

        let match = assetPaths?.[name];

        if (!match) {
            if (settings.ui.legacyMediaFindings) {
                return "";
            }

            match = getClosestMatch(char, name);

            if (!match) {
                return "";
            }
        }

        let pSrc = match.srcPaths[0];

        if (match.srcPaths.length > 1) {
            if (cx === null) {
                const chatID = arg.ch;
                cx = pickHashRand(chatID, (char.chaId || "global") + chatID);
            }
            const selIndex = Math.floor(cx * match.srcPaths.length);
            pSrc = match.srcPaths[selIndex];
        }

        const p = await getFileSrcCached(pSrc, signal, rejectFailedAssetReads);
        signal?.throwIfAborted();
        const sourceType = mediaSourceType(pSrc, match.ext);
        switch (type) {
            case "raw":
            case "path":
                return p;
            case "img":
                return `<img src="${p}" alt="${p}" style="${assetWidthString} "/>`;
            case "image":
                return `<div class="risu-inlay-image"><img src="${p}" alt="${p}" style="${assetWidthString}"/></div>\n`;
            case "video":
                return `<video controls autoplay loop><source src="${p}"${sourceType}></video>\n`;
            case "video-img":
                return `<video autoplay muted loop><source src="${p}"${sourceType}></video>\n`;
            case "audio":
                return `<audio controls autoplay loop><source src="${p}"${sourceType}></audio>\n`;
            case "bg":
                if (mode === "back") {
                    return `<div style="width:100%;height:100%;background: linear-gradient(rgba(0, 0, 0, 0.8), rgba(0, 0, 0, 0.8)),url(${p}); background-size: cover;"></div>`;
                }
                break;
            case "asset": {
                if (match.ext && videoExtensions.includes(match.ext)) {
                    return `<video autoplay muted loop><source src="${p}"${sourceType}></video>\n`;
                }
                return `<img src="${p}" alt="${p}" style="${assetWidthString} "/>\n`;
            }
            case "bgm":
                return `<div risu-ctrl="bgm___auto___${p}" style="display:none;"></div>\n`;
        }
        return "";
    });

    signal?.throwIfAborted();
    if (needsSourceAccess && data.includes("\uE9b4CHAR\uE9b4")) {
        data = data.replace(
            /\uE9b4CHAR\uE9b4/g,
            arg.charIcon ? await readRenderFileSrc(arg.charIcon, signal, rejectFailedAssetReads) : "",
        );
    }
    if (needsSourceAccess && data.includes("\uE9b4USER\uE9b4")) {
        data = data.replace(
            /\uE9b4USER\uE9b4/g,
            arg.userIcon ? await readRenderFileSrc(arg.userIcon, signal, rejectFailedAssetReads) : "",
        );
    }

    return data;
}

/**
 * The character asset closest to `name` (lower-cased) by `boundedDistance` of the trimmed names, the
 * first one on a tie; null past `assetMaxDifference`. The result per trimmed name, a miss included,
 * is cached on the asset list's index, which a change of the list replaces (and a render that read
 * it reruns). A miss is reused only at a cutoff no greater than its own. A lookup that has to compute while the
 * index holds `FUZZY_RESULT_LIMIT` results clears them first (a retried miss at a larger cutoff included).
 */
function getClosestMatch(
    char: simpleCharacterArgument | character | AnyClientCharacter,
    name: string,
): AssetPaths[string] | null {
    const assets = char.additionalAssets;
    if (!assets) return null;

    const index = fuzzyIndexOf(assets);
    const trimmedName = trimmer(name);
    const threshold = settings.ui.assetMaxDifference;
    const cutoff = Number.isFinite(threshold) ? Math.floor(threshold) : Infinity;
    let cached = index.results.get(trimmedName);
    if (!cached || (!cached.match && cutoff > cached.cutoff)) {
        cached = { match: closestAsset(index, trimmedName, cutoff), cutoff };
        if (index.results.size >= FUZZY_RESULT_LIMIT) {
            index.results.clear();
        }
        index.results.set(trimmedName, cached);
    }
    const best = cached.match;
    // Keep JS comparison semantics for NaN, infinities, and old non-number settings values.
    if (!best || best.dist > threshold) {
        return null;
    }
    return { srcPaths: [best.path], ext: best.ext };
}

/**
 * A record's frozen list's index is built once per list (an edit replaces the list), and so is the
 * frozen list of a character version snapshot. A record list's
 * wrapper (a list of another shape) gets its source's, else (until the module root creates the
 * source) one built untracked, with a dependency that reruns the render once the source exists; that
 * one is reused only while the list's write stamp is unchanged, so a lookup after an edit in that
 * window builds it again. Any other list is built per lookup, tracked (a `$state` array's edit reruns
 * the render).
 */
function fuzzyIndexOf(assets: AssetTuples): FuzzyIndex {
    if (isFrozenAssetList(assets) || isVersionSnapshotList(assets)) {
        let index = frozenFuzzyIndexes.get(assets);
        if (!index) {
            index = buildFuzzyIndex(assets);
            frozenFuzzyIndexes.set(assets, index);
        }
        return index;
    }
    if (!isRecordWrapper(assets)) {
        return buildFuzzyIndex(assets);
    }
    const source = fuzzyIndexes.get(assets);
    if (source) {
        return source.index;
    }
    fuzzySourcesVersion;
    const stamp = wrapperFieldStamp(assets);
    const pending = pendingFuzzyLists.get(assets);
    if (pending && pending.stamp !== null && pending.stamp === stamp) {
        return pending.index;
    }
    const index = untrack(() => buildFuzzyIndex(assets));
    if (pendingFuzzyLists.size === 0) {
        // Not from here: a lookup runs inside a render's derived, which must not write state.
        queueMicrotask(() => pendingFuzzyVersion++);
    }
    pendingFuzzyLists.set(assets, { index, stamp });
    return index;
}

function buildFuzzyIndex(assets: AssetTuples): FuzzyIndex {
    const index: FuzzyIndex = { assets: [], exact: new Map(), results: new Map(), hasLegacyOverflow: false };
    for (const asset of assets) {
        const name = assetLookupName(asset);
        if (name === null) continue;
        const entry: FuzzyAsset = { trimmed: trimmer(name), path: asset[1], ext: asset[2] };
        index.assets.push(entry);
        index.hasLegacyOverflow ||= entry.trimmed.length > 32767;
        if (!index.exact.has(entry.trimmed)) {
            index.exact.set(entry.trimmed, entry);
        }
    }
    return index;
}

function closestAsset(index: FuzzyIndex, trimmedName: string, threshold: number): FuzzyMatch {
    const exact = index.exact.get(trimmedName);
    if (exact) {
        return { path: exact.path, ext: exact.ext, dist: 0 };
    }
    let best: FuzzyMatch = null;
    for (const asset of index.assets) {
        const cutoff = Math.min(best ? best.dist - 1 : Infinity, threshold);
        const dist = boundedDistance(trimmedName, asset.trimmed, cutoff);
        if (dist <= cutoff && (!best || dist < best.dist)) {
            best = { path: asset.path, ext: asset.ext, dist };
            // The exact map already answered distance 0. Overflow can still beat a distance 1.
            if (dist === 1 && !index.hasLegacyOverflow && trimmedName.length <= 32767) break;
        }
    }
    return best;
}

function trimmer(str: string) {
    const ext = ["webp", "png", "jpg", "jpeg", "gif", "mp4", "webm", "avi", "m4p", "m4v", "mp3", "wav", "ogg"];
    for (const e of ext) {
        if (str.endsWith("." + e)) {
            str = str.substring(0, str.length - e.length - 1);
        }
    }

    return str.trim().replace(/[_ -.]/g, "");
}

const INLAY_BATCH_SIZE = 4;

/**
 * Expands `{{inlay::id}}`, `{{inlayed::id}}`, and `{{inlayeddata::id}}` (the last two wrapped in a
 * `risu-inlay-image` block) from `getInlayMedia` (`src/ts/process/files/inlays.ts`: the asset key, no bytes).
 * Images use `getFileSrc` with the render's failure opt-in; `hideAllImages` removes them without reading bytes.
 * Audio and video use `getDirectAssetSrc`, else `getInlayObjectUrl`. Signature inlay markers are removed;
 * a missing inlay, or no URL for visible media, leaves the tag in place. Object URLs stay pinned for cached renders;
 * a page that loses its controlling worker renders later inlays through the fallback.
 */
async function parseInlayAssets(data: string, signal?: AbortSignal, rejectFailedAssetReads = false) {
    signal?.throwIfAborted();
    const markers = /{{(inlay|inlayed|inlayeddata)::(.+?)}}/g;
    let match = markers.exec(data);
    if (!match) return data;

    const expand = async ([tag, type, id]: RegExpExecArray) => {
        const media = await readRenderIO(() => getInlayMedia(id), signal);
        if (!media) return tag;
        if (media.type === "signature" || (media.type === "image" && settings.ui.hideAllImages)) return "";

        let html: string;
        if (media.type === "image") {
            const url = await readRenderFileSrc(media.asset, signal, rejectFailedAssetReads);
            if (!url) return tag;
            html = `<img src="${url}"/>`;
        } else if (media.type === "audio" || media.type === "video") {
            const url = getDirectAssetSrc(media.asset) ?? (await readRenderIO(() => getInlayObjectUrl(id), signal));
            if (!url) return tag;
            html = `<${media.type} controls><source src="${url}"${mediaSourceType(media.asset)}></${media.type}>`;
        } else return tag;
        return type === "inlay" ? html : `<div class="risu-inlay-image">${html}</div>\n\n`;
    };

    // Bound simultaneous media reads and apply results (including failures) in marker order.
    let output = "";
    let from = 0;
    while (match) {
        const batch: RegExpExecArray[] = [];
        while (match && batch.length < INLAY_BATCH_SIZE) {
            batch.push(match);
            match = markers.exec(data);
        }
        // Observe every rejection up front, even when an earlier marker fails first.
        const results = batch.map((marker) => expand(marker).catch((error: unknown) => ({ error })));
        for (const [i, pending] of results.entries()) {
            const result = await pending;
            signal?.throwIfAborted();
            if (typeof result !== "string") throw result.error;
            const marker = batch[i];
            output += data.slice(from, marker.index) + result;
            from = marker.index + marker[0].length;
        }
    }
    return output + data.slice(from);
}

export interface simpleCharacterArgument {
    type: "simple";
    additionalAssets?: readonly (readonly [string, string, string])[];
    customscript: customscript[];
    chaId: string;
    emotionImages?: readonly (readonly [string, string])[];
}

function parseThoughtsAndTools(data: string) {
    if (!data.includes("<Thoughts>") && !data.includes("<tool_call>")) return data;
    // A complete outer block keeps its nested markup. An incomplete one leaves
    // complete children visible, even while the rest of a message is streaming.
    const stack: number[] = [];
    const blocks: { start: number; close: number }[] = [];
    for (const tag of data.matchAll(/<\/?Thoughts>/g)) {
        if (tag[0] === "<Thoughts>") {
            stack.push(tag.index);
            continue;
        }
        const start = stack.pop();
        if (start === undefined) continue;
        while (blocks.length && blocks.at(-1)!.start > start) blocks.pop();
        blocks.push({ start, close: tag.index });
    }

    let result = "";
    let from = 0;
    for (const { start, close } of blocks) {
        const thought = data.slice(start + "<Thoughts>".length, close);
        result += data.slice(from, start) + `<details><summary>${language.cot}</summary>${thought}</details>`;
        from = close + "</Thoughts>".length;
    }
    data = result + data.slice(from);
    result = "";
    from = 0;
    for (const { match, body, end } of markedBodies(data, /<tool_call>/g, "</tool_call>", 1)) {
        const name = body.split("\uf100", 2)[1] ?? "unknown";
        result +=
            data.slice(from, match.index) +
            `<div class="x-risu-tool-call">🛠️ ${language.toolCalled.replace("{{tool}}", name)}</div>\n\n`;
        from = end;
    }
    return result + data.slice(from);
}

/**
 * Renders a message body for display, in this order:
 * 1. `parseAdditionalAssets`, when a character is available, with picks seeded by the absolute index;
 * 2. the server script stage (`transformClient.ts` `serverProcessScript`, `editdisplay`; target `background` in
 *    `back` mode, else `message`), skipped without a character or a transform context;
 * 3. the asset pass again, only when the script stage changed the text; then `parseInlayAssets`;
 * 4. `<Thoughts>` to a collapsed `<details>`, `<tool_call>` to a notice;
 * 5. each `<style ...>...</style>` in any case to a hex `<risu-style>`, carrying its attributes,
 *    so Markdown and the sanitizer leave that CSS alone; the trim step scopes any ordinary styles too;
 * 6. Markdown (`renderHighlightableMarkdown`), in `normal` and `notrim` modes only;
 * 7. before return in every mode, inspect ordinary and decoded hex style bodies. If the selected chat is
 *    windowed and any body is unproven, await a full read coalesced per chat. Busy chats and refused loads
 *    leave evaluation on held rows. Work/window changes retry once idle, and
 *    successful hydration refreshes affected mounted rows, including their streaming style caches. This also
 *    covers `notrim`: ChatBody trims it later, and the trim CBS-parses each style for the selected chat.
 *    `literalStyles` evaluates no style, so it skips this step;
 * 8. `trimMarkdown`, except in `notrim`, which answers the Markdown output unsanitized, and in `pretranslate`,
 *    which sanitizes it but leaves every style encoded for the trim that follows the translation.
 *
 * The transform context is `capturedTransform` (null: none), or captured here before the first await when it is
 * omitted. `{{source::char}}` is the image of the owner of the render's chat (the capture's, else the selected
 * chat) under the card that chat uses, else of the selected character; `{{source::user}}` is that chat's persona icon.
 * Both are read untracked before the first await and shared by both asset passes.
 * The signal is checked before each awaited stage (both asset passes, the script stage, inlays and Markdown)
 * and after the last; Markdown highlighting also checks before each fence and after each language import.
 * `serverProcessScript` also checks it on entry. Asset failures resolve `""` unless `rejectFailedAssetReads`
 * opts into rejections for ChatBody: network failures, 408, 429 and 5xx are transient, while permanent
 * HTTP refusals are not retried; missing/empty files still resolve `""`.
 * Rejected inlay record and media reads are also marked transient.
 */
export async function ParseMarkdown(
    data: string,
    charArg: character | simpleCharacterArgument | AnyClientCharacter | string = null,
    mode: "normal" | "back" | "pretranslate" | "notrim" = "normal",
    chatID = -1,
    cbsConditions: CbsConditions = {},
    /** A render that captured its transform context earlier (`ChatBody`); null: no context (the script stage is skipped). */
    capturedTransform?: CapturedTransform | null,
    signal?: AbortSignal,
    options: {
        rejectFailedAssetReads?: boolean;
        metadata?: MarkdownRenderMetadata;
        prepared?: (prepared: PreparedMarkdown, format: () => Promise<string>) => Promise<string>;
        /** For another person's text: macros in its styles stay text, so no URL there carries the user's data. */
        literalStyles?: boolean;
        /** Which media of other servers stay open, see `trimMarkdown`. */
        mayLoad?: MayLoad | null;
    } = {},
) {
    const prepared = await prepareMarkdown(
        data,
        charArg,
        mode,
        chatID,
        cbsConditions,
        capturedTransform,
        signal,
        options,
    );
    signal?.throwIfAborted();
    const { metadata, literalStyles, mayLoad } = options;
    const format = () => formatPreparedMarkdown(prepared, signal, metadata, literalStyles, mayLoad);
    return options.prepared ? options.prepared(prepared, format) : format();
}

async function prepareMarkdown(
    data: string,
    charArg: character | simpleCharacterArgument | AnyClientCharacter | string = null,
    mode: "normal" | "back" | "pretranslate" | "notrim" = "normal",
    chatID = -1,
    cbsConditions: CbsConditions = {},
    /** A render that captured its transform context earlier (`ChatBody`); null: no context (the script stage is skipped). */
    capturedTransform?: CapturedTransform | null,
    signal?: AbortSignal,
    options: {
        rejectFailedAssetReads?: boolean;
        metadata?: MarkdownRenderMetadata;
        prepared?: (prepared: PreparedMarkdown, format: () => Promise<string>) => Promise<string>;
    } = {},
) {
    signal?.throwIfAborted();
    noteRenderText(data, options.metadata);
    let firstParsed = "";
    const additionalAssetMode = mode === "back" ? "back" : "normal";
    const resolved = typeof charArg === "string" ? findCharacterbyId(charArg) : charArg;
    const char = resolved?.type === "group" ? null : resolved;
    // The server transform's context: the caller's, or captured before the first await.
    const transform = char ? (capturedTransform === undefined ? captureTransform(chatID) : capturedTransform) : null;
    // The chat this render is for, also when the server path does not apply (no transform).
    const renderRef = transform?.chatRef ?? untrack(() => currentChatRef());
    const coordinates = untrack(() => chatCoordinates(renderRef));
    const assetChatIndex = chatID < 0 ? chatID : (coordinates?.startIndex ?? 0) + chatID;
    const styleTarget = untrack(() => {
        if (!renderRef) return undefined;
        const id = transform?.messageId ?? (chatID < 0 ? undefined : findChat(renderRef)?.message[chatID]?.chatId);
        return id || chatID < 0 ? styleHistoryRowKey(renderRef, id) : undefined;
    });
    // Resolve the chat owner's source icon before either asset pass can await.
    // Untracked: a render must not rerun on a persona change elsewhere.
    const sourceIcons = untrack(() => {
        // The card the render's chat uses: a chat pinned to a character version shows its snapshot's image.
        const sourceChar = (renderRef ? effectiveCharacter(renderRef) : null) ?? effectiveCharacter();
        return {
            charIcon: sourceChar?.image,
            userIcon: char ? getUserIcon(renderRef) : undefined,
        };
    });

    if (char) {
        signal?.throwIfAborted();
        data = await parseAdditionalAssets(
            data,
            char,
            additionalAssetMode,
            {
                ch: assetChatIndex,
                ...sourceIcons,
            },
            signal,
            options.rejectFailedAssetReads,
        );
        noteRenderText(data, options.metadata);
        firstParsed = data;
    }

    // Without a context the script stage is skipped: the text stays as it is.
    if (char && transform) {
        signal?.throwIfAborted();
        data = (
            await serverProcessScript(
                char,
                data,
                "editdisplay",
                chatID,
                cbsConditions,
                transform,
                mode === "back" ? "background" : "message",
                signal,
            )
        ).data;
    }

    noteRenderText(data, options.metadata);
    if (firstParsed !== data && char) {
        signal?.throwIfAborted();
        data = await parseAdditionalAssets(
            data,
            char,
            additionalAssetMode,
            {
                ch: assetChatIndex,
                ...sourceIcons,
            },
            signal,
            options.rejectFailedAssetReads,
        );
    }

    noteRenderText(data, options.metadata);
    signal?.throwIfAborted();
    data = await parseInlayAssets(data ?? "", signal, options.rejectFailedAssetReads);
    signal?.throwIfAborted();

    noteRenderText(data, options.metadata);
    return { text: data, mode, styleTarget };
}

export type PreparedMarkdown = {
    text: string;
    mode: "normal" | "back" | "pretranslate" | "notrim";
    styleTarget?: string;
};

/** Formatting and history admission stay together; certified finished hits alone may skip both. */
async function formatPreparedMarkdown(
    prepared: PreparedMarkdown,
    signal?: AbortSignal,
    metadata?: MarkdownRenderMetadata,
    literalStyles = false,
    mayLoad?: MayLoad | null,
) {
    signal?.throwIfAborted();
    const { mode, styleTarget } = prepared;
    let data = parseThoughtsAndTools(prepared.text);

    data = encodeStyle(data);
    if (mode === "normal" || mode === "notrim") {
        signal?.throwIfAborted();
        data = await renderHighlightableMarkdown(data, signal, metadata);
        signal?.throwIfAborted();
    }
    // Both immediate trims and ChatBody's later trim evaluate styles for the selected chat.
    // Inspect the final HTML, including styles introduced by transforms, assets, inlays or Markdown.
    const styleRef = untrack(() => currentChatRef());
    if (!literalStyles && chatCoordinates(styleRef)?.partial && !stylesAreHistoryFree(data)) {
        signal?.throwIfAborted();
        const admission = styleHistoryAdmission(styleRef!);
        const flight = loadStyleHistory(admission);
        if (flight) await flight;
        signal?.throwIfAborted();
        if (chatOwnerToken(styleRef!.chaId) === admission.owner && chatCoordinates(styleRef)?.partial) {
            waitForStyleHistory(admission, styleTarget, signal);
        }
    }
    noteRenderText(data, metadata);
    if (mode === "notrim") return data;
    // Serializing the translated HTML would escape a restored style's text, and a model would have to repeat it.
    if (mode === "pretranslate") return encodeStyle(DOMPurify.sanitize(data, trimPurifyConfig));
    return trimMarkdown(data, metadata, literalStyles, mayLoad);
}

type StyleHistoryState = {
    active: boolean;
    busy: boolean;
    window: ReturnType<typeof chatWindow>;
    install: number;
};
type StyleHistoryWaiter = { target?: string; signal?: AbortSignal; remove: () => void };
type StyleHistoryAdmission = {
    ref: ChatRef;
    owner: string;
    observed?: StyleHistoryState;
    version: number;
    attempted: number;
    flight?: Promise<void>;
    waiting: Set<StyleHistoryWaiter>;
};
const styleHistoryAdmissions = new Map<string, StyleHistoryAdmission>();
const styleHistoryListeners = new Map<string, Set<() => void>>();
let styleHistoryRevision = $state(0);
const noteStyleHistory = () =>
    untrack(() => {
        styleHistoryRevision += 1;
    });
const styleHistoryRowKey = (ref: ChatRef, id?: string) =>
    JSON.stringify([ref.chaId, ref.chatId, chatOwnerToken(ref.chaId), id ?? null]);

/** Mounted rows discard cached streaming styles after their refused history read eventually succeeds. */
export function onStyleHistoryLoaded(ref: ChatRef, id: string | undefined, refresh: () => void): () => void {
    const key = styleHistoryRowKey(ref, id);
    let listeners = styleHistoryListeners.get(key);
    if (!listeners) styleHistoryListeners.set(key, (listeners = new Set()));
    listeners.add(refresh);
    return () => {
        listeners.delete(refresh);
        if (!listeners.size) {
            styleHistoryListeners.delete(key);
            for (const admission of styleHistoryAdmissions.values()) {
                for (const waiter of admission.waiting) if (waiter.target === key) waiter.remove();
            }
        }
    };
}

function styleHistoryAdmission(ref: ChatRef): StyleHistoryAdmission {
    const owner = chatOwnerToken(ref.chaId);
    const key = JSON.stringify([ref.chaId, ref.chatId, owner]);
    let admission = styleHistoryAdmissions.get(key);
    if (!admission) {
        admission = { ref: { ...ref }, owner, version: 0, attempted: -1, waiting: new Set() };
        styleHistoryAdmissions.set(key, admission);
        // Keep refusal memory across the gap between a chunk's aborted render and its replacement.
        // Idle entries retain no rows, signals or callbacks and have a bounded cache.
        for (const [oldKey, old] of styleHistoryAdmissions) {
            if (styleHistoryAdmissions.size <= 64) break;
            if (old !== admission && !old.flight && !old.waiting.size) styleHistoryAdmissions.delete(oldKey);
        }
    }
    return admission;
}

function observeStyleHistory(admission: StyleHistoryAdmission): StyleHistoryState {
    const ref = admission.ref;
    const state = {
        active: chatOwnerToken(ref.chaId) === admission.owner && !!findChat(ref),
        busy: chatHasUnackedWork(ref) || (isChatGenerating(ref) && isChatStreamedHere(ref)),
        window: chatWindow(ref),
        install: chatInstallVersion(ref),
    };
    const previous = admission.observed;
    if (
        !previous ||
        state.active !== previous.active ||
        state.busy !== previous.busy ||
        state.window !== previous.window ||
        state.install !== previous.install
    ) {
        admission.observed = state;
        admission.version += 1;
    }
    return state;
}

function loadStyleHistory(
    admission: StyleHistoryAdmission,
    state = observeStyleHistory(admission),
): Promise<void> | undefined {
    if (admission.flight) return admission.flight;
    if (!state.active || !(state.window?.hasOlder || state.window?.hasNewer)) return;
    if (state.busy || admission.attempted === admission.version) return;
    admission.attempted = admission.version;
    admission.flight = ensureFullChatLoaded(admission.ref)
        .then(
            () => {},
            () => {},
        )
        .finally(() => {
            admission.flight = undefined;
            noteStyleHistory();
        });
    noteStyleHistory();
    return admission.flight;
}

function waitForStyleHistory(admission: StyleHistoryAdmission, target?: string, signal?: AbortSignal) {
    if (signal?.aborted) return;
    if ([...admission.waiting].some((waiter) => waiter.target === target && waiter.signal === signal)) return;
    const waiter: StyleHistoryWaiter = {
        target,
        signal,
        remove: () => {
            signal?.removeEventListener("abort", waiter.remove);
            if (admission.waiting.delete(waiter)) noteStyleHistory();
        },
    };
    admission.waiting.add(waiter);
    signal?.addEventListener("abort", waiter.remove, { once: true });
    noteStyleHistory();
}

// Only outstanding style reads subscribe to work/window changes. Text chunks do not advance this state.
$effect.root(() => {
    $effect(() => {
        styleHistoryRevision;
        for (const [key, admission] of styleHistoryAdmissions) {
            if (!admission.flight && !admission.waiting.size) continue;
            const state = observeStyleHistory(admission);
            if (admission.flight) continue;
            untrack(() => {
                if (!state.active || !(state.window?.hasOlder || state.window?.hasNewer)) {
                    const targets = new Set([...admission.waiting].map((waiter) => waiter.target));
                    for (const waiter of admission.waiting) waiter.remove();
                    styleHistoryAdmissions.delete(key);
                    if (state.active)
                        for (const target of targets) {
                            if (target) for (const refresh of styleHistoryListeners.get(target) ?? []) refresh();
                        }
                } else if (!state.busy) {
                    void loadStyleHistory(admission, state);
                }
            });
        }
    });
});

/** Proves every body a later trim can CBS-parse; malformed style-like markup is not a proof. */
function stylesAreHistoryFree(html: string): boolean {
    if (!/<\/?(?:risu-)?style/i.test(html)) return true;
    let proven = true;
    const rest = replaceStyleBlocks(html, "inspect", ({ encoded, body }) => {
        if (encoded) {
            if (!/^(?:[a-f\d]{2})*$/i.test(body)) proven = false;
            body = Buffer.from(body, "hex").toString("utf-8");
        }
        if (!isDisplayCbsHistoryFree(body)) proven = false;
        return "";
    });
    // The HTML parser can repair markup that our extractor does not understand.
    return proven && !/<\/?(?:risu-)?style/i.test(rest);
}

/** Evidence accumulated across preparation, translation, and sanitizing, never registry handles. */
export type MarkdownRenderMetadata = {
    reusable: boolean;
    hasStyles: boolean;
    blockedImports: { host: string; url: string }[];
};

function noteRenderText(text: string, metadata?: MarkdownRenderMetadata) {
    if (!metadata || !text) return;
    metadata.hasStyles ||= /<\/?(?:risu-)?style|@import\b/i.test(text);
    if (/blob:/i.test(text)) metadata.reusable = false;
    // Repaired or incomplete markup is not a reusable-style proof. Admission still inspects the DOM.
    const rest = replaceStyleBlocks(text, "inspect", () => "");
    if (/<\/?(?:risu-)?style/i.test(rest)) metadata.reusable = false;
}

function restoreRenderStyles(root: HTMLElement, metadata?: MarkdownRenderMetadata, literalStyles = false) {
    if (!metadata) return restoreStyles(root, literalStyles);
    // Prove the DOM's decoded text before restoration can consume CBS, including template trees.
    const inspect = (tree: HTMLElement | DocumentFragment) => {
        for (const node of tree.querySelectorAll("style, risu-style, template")) {
            if (node.localName === "template") {
                inspect((node as HTMLTemplateElement).content);
                continue;
            }
            metadata.hasStyles = true;
            let text = node.textContent ?? "";
            if (node.localName === "risu-style") {
                if (!/^(?:[a-f\d]{2})*$/i.test(text)) metadata.reusable = false;
                text = Buffer.from(text, "hex").toString("utf-8");
            }
            if (!isCbsPlainText(text) || /blob:/i.test(text)) metadata.reusable = false;
            for (const attr of node.attributes) if (/blob:/i.test(attr.value)) metadata.reusable = false;
        }
    };
    inspect(root);
    collectBlockedCssImports(
        (host, url) => {
            if (!metadata.blockedImports.some((item) => item.host === host && item.url === url))
                metadata.blockedImports.push({ host, url });
        },
        () => restoreStyles(root, literalStyles),
    );
}

const trimPurifyConfig = {
    ADD_TAGS: [
        "iframe",
        "style",
        "risu-style",
        "x-em",
        "annotation",
        "semantics",
        "mrow",
        "mi",
        "mo",
        "mn",
        "msup",
        "msub",
        "mfrac",
        "msqrt",
    ],
    ADD_ATTR: [
        "allow",
        "allowfullscreen",
        "frameborder",
        "scrolling",
        "risu-ctrl",
        "risu-btn",
        "risu-form",
        "risu-trigger",
        "risu-mark",
        "risu-id",
        "x-hl-lang",
        "x-hl-text",
    ],
};

// Onboarding HTML can bind clicks/inputs/actions to chat variables and modal controls, so it
// gets the regular message config plus the four onboarding binding attributes. Messages never do.
const onboardingPurifyConfig = {
    ...trimPurifyConfig,
    ADD_ATTR: [
        ...trimPurifyConfig.ADD_ATTR,
        "risu-change-var-name",
        "risu-change-var-value",
        "risu-change-var-mode",
        "risu-onboarding-action",
    ],
};

/**
 * Renders a character's onboarding HTML: assets and CBS are resolved, then it goes through the
 * same DOMPurify, `<style>` scoping, `@import` filtering, and remote-media closing as chat
 * messages. Returns an empty string while safe boot's CSS switch (`SafeModeStore`) is active.
 * Scoped styles are prefixed with `.chattext`, so callers must render inside a `.chattext` element.
 */
export async function parseOnboardingHTML(
    data: string,
    char: DeepReadonly<character | ClientCharacter>,
    options: { chatRef?: ChatRef | null; signal?: AbortSignal } = {},
): Promise<string> {
    if (!data || get(SafeModeStore)) {
        return "";
    }
    const { chatRef, signal } = options;
    let rendered = await parseAdditionalAssets(
        data,
        char as character | AnyClientCharacter,
        "normal",
        { ch: -1 },
        signal,
    );
    signal?.throwIfAborted();
    rendered = risuChatParserForDisplay(rendered, {
        chara: char as character,
        ...(chatRef ? { chatRef } : {}),
    });
    rendered = await parseInlayAssets(rendered, signal);
    signal?.throwIfAborted();
    rendered = encodeStyle(rendered);
    return trimMarkdownWithConfig(rendered, onboardingPurifyConfig, undefined, false, loadsUnasked);
}

/**
 * Sanitizes rendered HTML (DOMPurify with `trimPurifyConfig` and this module's hooks), then turns each
 * `<risu-style>` element into a `<style>`, retaining sanitized attributes. Every style's CSS, including ordinary
 * styles the encoder missed, is CBS-parsed again (`risuChatParser`, the selected chat; `literalStyles` leaves
 * macros as text, see `ParseMarkdown`), class selectors prefixed `x-risu-` and every selector scoped under
 * `.chattext`, and only approved `@import` targets retained. A style whose CBS or CSS parse fails (a
 * `CbsLimitError` included) becomes `CSS ERROR: ...` text with `returnCSSError`, else nothing.
 * The CSS is set as the element's text, not fed back to the HTML parser during restoration.
 * Successful scoping reuses a bounded cache keyed by the exact CSS after CBS evaluation.
 * Media of other servers are closed (`remoteMedia.ts`) except what `mayLoad` lets through. Null closes nothing: for
 * text whose macros stay text, since its addresses carry nothing of the user's, and for HTML that no page shows.
 */
export function trimMarkdown(
    data: string,
    metadata?: MarkdownRenderMetadata,
    literalStyles = false,
    mayLoad: MayLoad | null = literalStyles ? null : loadsUnasked,
) {
    return trimMarkdownWithConfig(data, trimPurifyConfig, metadata, literalStyles, mayLoad);
}

function trimMarkdownWithConfig(
    data: string,
    purifyConfig: typeof trimPurifyConfig,
    metadata?: MarkdownRenderMetadata,
    literalStyles = false,
    mayLoad: MayLoad | null = literalStyles ? null : loadsUnasked,
) {
    noteRenderText(data, metadata);
    if (!data) {
        return "";
    }

    // Plain messages keep the string path. Check the sanitized output too: only the
    // parsed tree decides which elements need scoping, never the encoder's spelling.
    const mayHoldMedia = mayLoad && data.includes("<") && /src|poster|background|style|<svg/i.test(data);
    if (!mayHoldMedia && !/<(?:risu-)?style/i.test(data)) {
        const sanitized = DOMPurify.sanitize(data, purifyConfig);
        if (!/<(?:risu-)?style/i.test(sanitized)) {
            noteRenderText(sanitized, metadata);
            return sanitized;
        }
        data = sanitized;
    }

    // Decoded CSS must never be handed back to the HTML sanitizer as <style>
    // text: DOMPurify drops style nodes whose CSS contains '<' (SAFE_FOR_XML),
    // which silently deletes svg data-uris and markup-like content strings.
    // Take the DOM out of the sanitize we already run and swap the elements in
    // place instead, so the CSS never re-enters the HTML parser at all.
    // RETURN_DOM hands back the sanitized <body>, typed as Node. It is null only
    // for empty input, which the guard above already excludes.
    const root = DOMPurify.sanitize(data, {
        ...purifyConfig,
        RETURN_DOM: true,
    }) as HTMLElement | null;
    if (!root) {
        return "";
    }

    restoreRenderStyles(root, metadata, literalStyles);
    if (mayLoad) closeRemoteMedia(root, mayLoad, mayLoad === loadsUnasked ? closedSheets : undefined);
    const html = root.innerHTML;
    noteRenderText(html, metadata);
    return html;
}

const HTML_NAMESPACE = "http://www.w3.org/1999/xhtml";

/** Restores encoded styles and scopes ordinary styles in the sanitized tree through the same CSS path. */
function restoreStyles(root: HTMLElement | DocumentFragment, literalStyles: boolean) {
    // Only actual elements are processed; tag text inside an attribute stays inert.
    // Snapshot both kinds before replacing any, so a restored style is scoped once.
    for (const el of Array.from(root.querySelectorAll("risu-style, style, template"))) {
        // Template contents have their own tree, outside querySelectorAll's descendants.
        if (el.localName === "template") {
            const content = (el as HTMLTemplateElement).content;
            if (content) restoreStyles(content, literalStyles);
            continue;
        }
        const text = el.textContent ?? "";
        const decoded = decodeStyleContent(text, el.localName === "risu-style", literalStyles);
        if (decoded.css === undefined) {
            el.replaceWith(root.ownerDocument.createTextNode(decoded.fallback ?? ""));
            continue;
        }
        const namespace = el.namespaceURI || el.parentElement?.namespaceURI;
        const style =
            namespace && namespace !== HTML_NAMESPACE
                ? root.ownerDocument.createElementNS(namespace, "style")
                : root.ownerDocument.createElement("style");
        for (const { name, value } of Array.from(el.attributes)) style.setAttribute(name, value);
        // HTML <style> is RAWTEXT, so '</style' is the only sequence that can end the
        // block early and leak the rest of the CSS as markup once this string is
        // parsed again ('\/' is still '/' inside CSS). Foreign <style> elements keep
        // their namespace so HTML serialization escapes '<' and '&' in their text.
        style.textContent = decoded.css.replaceAll(/<\/(?=style)/gi, "<\\/");
        el.replaceWith(style);
    }
}

/**
 * `trimMarkdown` for a chat row whose styles its chat screen shares (`chatStyles.ts`):
 * the same sanitized tree with its `<risu-style>`s restored, `prepare` run on it, then shareable
 * styles replaced by an inert CSS comment in place, their CSS and sanitized attributes returned
 * in document order. Placeholders keep their attributes and structure (including `:empty`).
 * Layer/scope sheets and foreign-namespace (SVG/MathML) styles stay untouched at their row positions;
 * layers inside imports are not detected.
 */
export function trimMarkdownSharingStyles(
    data: string,
    prepare?: (root: HTMLElement) => void,
    metadata?: MarkdownRenderMetadata,
): { html: string; styles: ChatStyle[] } {
    noteRenderText(data, metadata);
    if (!data) {
        return { html: "", styles: [] };
    }
    const root = DOMPurify.sanitize(data, {
        ...trimPurifyConfig,
        RETURN_DOM: true,
    }) as HTMLElement | null;
    if (!root) {
        return { html: "", styles: [] };
    }
    restoreRenderStyles(root, metadata);
    if (metadata) noteRenderText(root.innerHTML, metadata);
    prepare?.(root);
    closeRemoteMedia(root, loadsUnasked, closedSheets);
    const styles: ChatStyle[] = [];
    for (const style of Array.from(root.querySelectorAll("style"))) {
        if (style.namespaceURI && style.namespaceURI !== HTML_NAMESPACE) continue;
        const css = style.textContent ?? "";
        if (css === "" || /@layer\b|\blayer\(|@scope\b/i.test(css)) continue;
        const attributes: [string, string][] = Array.from(style.attributes, ({ name, value }) => [name, value]);
        styles.push({ css, attributes });
        style.textContent = "/**/";
    }
    return { html: root.innerHTML, styles };
}

/**
 * Trims translated HTML lines and renders Markdown, checking the signal before each code fence and after each
 * language import during highlighting. A plain style in the translation is encoded first, as `ParseMarkdown` does.
 */
export async function postTranslationParse(data: string, signal?: AbortSignal, metadata?: MarkdownRenderMetadata) {
    noteRenderText(data, metadata);
    let lines = encodeStyle(data).split("\n");

    for (let i = 0; i < lines.length; i++) {
        const trimed = lines[i].trim();
        if (trimed.startsWith("<")) {
            lines[i] = trimed;
        }
    }

    data = await renderHighlightableMarkdown(lines.join("\n"), signal, metadata);
    return data;
}

/**
 * Markdown for text outside a chat row (a chat export, the playground docs): no `a` or `style` elements (plus
 * `forbidTags`) and no `style`, `href`, or `class` attributes; no assets, CBS, or style restore.
 */
export function parseMarkdownSafe(
    data: string,
    arg: {
        forbidTags?: string[];
    } = {},
) {
    return sanitizeExportHtml(renderMarkdown(md, data), arg);
}

function encodeStyle(txt: string) {
    return replaceStyleBlocks(txt, "encode", ({ attributes, body }) => {
        return "<risu-style" + attributes + ">" + Buffer.from(body).toString("hex") + "</risu-style>";
    });
}

type BlockedCssImport = { host: string; url: string };
function filterImageDeclarations(declarations: (CssDeclarationAST | CssCommentAST)[]) {
    return declarations.filter(
        (declaration) => declaration.type !== "declaration" || !hasCssImageUrlValue(declaration.value),
    );
}

function decodeStyleRule(
    rule: CssAtRuleAST,
    hosts: readonly string[],
    blocked: Map<string, BlockedCssImport>,
    hideImages: boolean,
): CssAtRuleAST | null {
    if (rule.type === "import") {
        const result = classifyCssImport(rule.import, hosts);
        if (result.outcome === "prompt") blocked.set(result.host, { host: result.host, url: result.url });
        return result.outcome === "allow" ? rule : null;
    }
    if (rule.type === "rule") {
        if (hideImages) rule.declarations = filterImageDeclarations(rule.declarations);
        if (rule.selectors) {
            for (let i = 0; i < rule.selectors.length; i++) {
                let slt: string = rule.selectors[i];
                if (slt) {
                    const parser = cssSelectorParser((root) => {
                        root.each((selector) => {
                            const first = selector.first;
                            const next = selector.nodes[1];
                            // Translated HTML can pass through trim again. Recognize only the
                            // leading descendant scope we emit; all other classes still get prefixed.
                            const scoped =
                                first?.type === "class" &&
                                first.value === "chattext" &&
                                next?.type === "combinator" &&
                                next.value === " ";
                            selector.walkClasses((classes) => {
                                if ((!scoped || classes !== first) && !classes.value.startsWith("x-risu-")) {
                                    classes.value = "x-risu-" + classes.value;
                                }
                            });
                            if (!scoped) {
                                selector.prepend(cssSelectorParser.combinator({ value: " " }));
                                selector.prepend(cssSelectorParser.className({ value: "chattext" }));
                            }
                        });
                    });

                    slt = parser.processSync(slt);

                    rule.selectors[i] = slt;
                }
            }
        }
    }
    if (hideImages && rule.type === "keyframes") {
        for (const frame of rule.keyframes) {
            if (frame.type === "keyframe") frame.declarations = filterImageDeclarations(frame.declarations);
        }
    }
    // Grouping rules carry nested style rules. Statement layers have no rules,
    // while keyframes and declaration blocks use different AST fields.
    if ("rules" in rule && rule.rules) {
        rule.rules = rule.rules.flatMap((child) => {
            const decoded = decodeStyleRule(child, hosts, blocked, hideImages);
            return decoded ? [decoded] : [];
        });
    }
    return rule;
}

const SCOPED_CSS_MAX_ENTRIES = 256;
const SCOPED_CSS_MAX_BYTES = 4 * 1024 * 1024;
const scopedCssCache = new Map<string, { css: string; blocked: BlockedCssImport[]; size: number }>();
let scopedCssCacheBytes = 0;
/** As `loadsUnasked` closes them. */
const closedSheets: ClosedSheets = new Map();
onCssImportPolicyChange(() => {
    closedSheets.clear();
    scopedCssCache.clear();
    scopedCssCacheBytes = 0;
});

/** Scopes post-CBS CSS; successful strings use an LRU bounded by entries and UTF-16 key/value bytes. */
function scopeCss(text: string): string {
    const hideImages = !!settings.ui.hideAllImages;
    // Set by `updateTextThemeAndCSS`, else Arial (`src/styles.css`). Asking for the computed style costs a recalculation.
    const appFonts = () => document.documentElement.style.getPropertyValue("--risu-font-family") || "Arial";
    const fonts = /@[f\\]/i.test(text) ? appFonts() : "";
    const key = `${hideImages}:${fonts}:${text}`;
    const hosts = currentCssImportHosts();
    const cached = scopedCssCache.get(key);
    if (cached !== undefined) {
        scopedCssCache.delete(key);
        scopedCssCache.set(key, cached);
        for (const { host, url } of cached.blocked) recordBlockedCssImport(host, url);
        return cached.css;
    }

    const blocked = new Map<string, BlockedCssImport>();
    checkCssStatementStrings(text);
    const ast = css.parse(text);
    const rules = ast?.stylesheet?.rules;
    if (rules) {
        ast.stylesheet.rules = rules.flatMap((rule) => {
            const decoded = decodeStyleRule(rule, hosts, blocked, hideImages);
            return decoded ? [decoded] : [];
        });
    }
    const scoped = confineCss(css.stringify(ast, { indent: "", compress: true }), fonts);
    const blockedHosts = [...blocked.values()];
    for (const { host, url } of blockedHosts) recordBlockedCssImport(host, url);
    const size =
        (key.length + scoped.length + blockedHosts.reduce((sum, item) => sum + item.host.length + item.url.length, 0)) *
        2;
    if (size > SCOPED_CSS_MAX_BYTES) return scoped;

    while (scopedCssCache.size >= SCOPED_CSS_MAX_ENTRIES || scopedCssCacheBytes + size > SCOPED_CSS_MAX_BYTES) {
        const oldest = scopedCssCache.keys().next().value!;
        scopedCssCacheBytes -= scopedCssCache.get(oldest)!.size;
        scopedCssCache.delete(oldest);
    }
    scopedCssCache.set(key, { css: scoped, blocked: blockedHosts, size });
    scopedCssCacheBytes += size;
    return scoped;
}

/**
 * Decodes an encoded style body when requested, evaluates CBS for the selected chat unless `literal`, then reuses
 * scoped CSS. A literal body with CBS stays out of `literalStyleSources`, where a chat row would find it unevaluated.
 * Returns the CSS on its own so the caller can put it into a real <style> element instead of a markup string.
 * On a CBS or CSS error the style is dropped and `fallback` holds the text that takes its place.
 */
const literalStyleSources = new Map<string, string>();
let literalStyleBytes = 0;
function decodeStyleContent(text: string, encoded: boolean, literal: boolean): { css?: string; fallback?: string } {
    try {
        const key = `${encoded ? "hex:" : "css:"}${text}`;
        const cached = literalStyleSources.get(key);
        if (cached !== undefined) return { css: scopeCss(cached) };
        if (encoded) text = Buffer.from(text, "hex").toString("utf-8");
        if (text.includes("{{") || text.includes("{#") || /<(?:user|char|bot)>/i.test(text))
            return { css: scopeCss(literal ? text : risuChatParser(text)) };
        const result = scopeCss(text);
        const bytes = 2 * (key.length + text.length);
        if (bytes <= SCOPED_CSS_MAX_BYTES) {
            while (
                literalStyleSources.size >= SCOPED_CSS_MAX_ENTRIES ||
                literalStyleBytes + bytes > SCOPED_CSS_MAX_BYTES
            ) {
                const first = literalStyleSources.keys().next().value!;
                literalStyleBytes -= 2 * (first.length + literalStyleSources.get(first)!.length);
                literalStyleSources.delete(first);
            }
            literalStyleSources.set(key, text);
            literalStyleBytes += bytes;
        }
        return { css: result };
    } catch (error) {
        if (settings.ui.returnCSSError) {
            return { fallback: `CSS ERROR: ${error}` };
        }
        return { fallback: "" };
    }
}

export { hasher } from "../hash";

export type { CbsConditions };

// The evaluator and the registry live in `shared/cbs/`, so the server runs the same code; the
// client supplies its host here.
type ClientCbsEvaluator = CbsEvaluator & { readonly host: CbsHost };
let cbsEvaluator: ClientCbsEvaluator | null = null;

/** Keep the proof's reads on the exact host captured by this evaluator. */
function createClientCbsEvaluator(host: CbsHost): ClientCbsEvaluator {
    return { ...createCbsEvaluator(host), host };
}

function clientCbsEvaluator(): ClientCbsEvaluator {
    cbsEvaluator ??= createClientCbsEvaluator(clientCbsHost());
    return cbsEvaluator;
}

/** The settings shared CBS reads (`CbsDatabase`), by their root names. */
const CBS_SETTING_KEYS = [
    "aiModel",
    "subModel",
    "maxContext",
    "promptTemplate",
    "mainPrompt",
    "jailbreak",
    "jailbreakToggle",
    "globalNote",
    "language",
] as const satisfies readonly (keyof CbsDatabase)[];

/**
 * The tab's CBS database: getters over the records, read when the evaluator reads them. Each setting
 * reads its view by root name (`readSettingsRoot`: a preset field from the selected preset, else its
 * section), or, with `presetField`, a preset field from that function. `characters` is the character
 * list, whose wrappers carry the chat module's compatibility `chats`/`chatPage` view
 * (`setCharacterChatView`), the shape shared CBS reads; the client type has no chats, hence the cast.
 * `maxContext` is the main model's effective size, the prompt preset's override applied as the
 * server's job database has it (`forwardPresetRoots`); the settings root stays the profile's.
 */
function cbsDatabase(presetField?: (rootKey: string) => unknown): CbsDatabase {
    const read = (key: SettingsRootKey) =>
        presetField !== undefined && isForwardedPresetRoot(key) ? presetField(key) : readSettingsRoot(key);
    const view = {};
    for (const key of CBS_SETTING_KEYS) {
        Object.defineProperty(view, key, {
            enumerable: true,
            get:
                key === "maxContext"
                    ? () =>
                          maxContextOverrideOf({
                              maxContextOverride: read("maxContextOverride"),
                              maxContextOverrideSize: read("maxContextOverrideSize"),
                          }) ?? read(key)
                    : () => read(key),
        });
    }
    Object.defineProperty(view, "characters", {
        enumerable: true,
        get: () => cbsCharacters() as unknown as CbsDatabase["characters"],
    });
    return Object.freeze(view) as CbsDatabase;
}

/**
 * The owner of the parse in progress when its chat is pinned to a character version: the effective
 * view that takes the head's place in the database's `characters` for that parse (`withParseOwner`).
 * `list` is that list, built on the parse's first read.
 */
let parseOwner: { chaId: string; character: AnyClientCharacter; list?: AnyClientCharacter[] } | null = null;

/**
 * The database's `characters`: the character list. During a parse for a pinned chat, the chat's owner
 * is the card that chat uses, in the head's place and at its index, so shared CBS finds the owner
 * (`contextChar`: by the parse's `chatRef`, else at the selected index) as the server's job database
 * has it. Every other character stays its head, as do the tab's own reads of the list.
 */
function cbsCharacters(): AnyClientCharacter[] {
    const list = characterList();
    const owner = parseOwner;
    if (!owner) {
        return list;
    }
    return (owner.list ??= list.map((entry) => (entry?.chaId === owner.chaId ? owner.character : entry)));
}

/**
 * Runs a shared CBS evaluation for `arg`'s chat (default: the selected character's selected chat)
 * with that chat's owner under the card it uses. Tracked: a parse in a `$derived` runs again when
 * the owner it runs under changes (the chat's pin, its snapshot's arrival). A chat that follows its
 * owner's card, and one whose snapshot is not loaded, parse as before.
 */
function withParseOwner<T>(arg: ClientCbsParseArg, run: () => T): T {
    // Without a `chatRef`, the selected chat's memoized state: such a parse does not depend on the
    // held chat object, only on the owner it runs under.
    const state = arg.chatRef ? effectiveCharacterState(arg.chatRef) : effectiveCharacterState();
    const previous = parseOwner;
    parseOwner = state.state === "ready" ? { chaId: state.character.chaId, character: state.character } : null;
    try {
        return run();
    } finally {
        parseOwner = previous;
    }
}

const tabCbsDatabase = cbsDatabase();

// Match the server's work limit so text the tab shows is also accepted by the server transform.
// Allow 2 s of UI-thread time per top-level parse (each row's pre-pass is one); the budget resets for each.
const CLIENT_CBS_LIMITS: CbsLimits = { maxWork: DEFAULT_CBS_MAX_WORK, maxMs: 2_000 };

function clientCbsHost(): CbsHost {
    return {
        limits: CLIENT_CBS_LIMITS,
        getDatabase: () => tabCbsDatabase,
        getUserName: getUserName,
        getPersonaPrompt: getPersonaPrompt,
        safeStructuredClone: safeStructuredClone,
        // A parse with a `chatRef` reads and writes that chat's variables, not the selected chat's.
        getChatVar: (key, chatRef) => (chatRef ? getChatVarOf(chatRef, key) : getChatVar(key)),
        setChatVar: (key, value, chatRef) => {
            if (chatRef) {
                setChatVarOf(chatRef, key, value);
            } else {
                setChatVar(key, value);
            }
        },
        getGlobalChatVar: (key, chatRef) => (chatRef ? getGlobalChatVarOf(chatRef, key) : getGlobalChatVar(key)),
        calcString: calcString,
        getModules: getModules,
        getModuleLorebooks: getModuleLorebooks,
        pickHashRand: pickHashRand,
        // Untracked, as the index store it replaces was: a parse inside a `$derived` does not rerun on a selection.
        getSelectedCharID: () => untrack(() => selectedIndex()),
        getModelInfo: getModelInfo,
        isMobile: false,
        appVer: appVer,
        getTriggerId: () => get(CurrentTriggerIdStore),
        getViewport: () => ({ width: window.innerWidth, height: window.innerHeight }),
        getBrowserLanguage: () => navigator.language,
    };
}

/** `CbsParseArg` as the client passes it: `chara` may be a chat-free client character. */
export type ClientCbsParseArg = Omit<CbsParseArg, "chara" | "getChatCoordinates"> & {
    chara?: CbsParseArg["chara"] | AnyClientCharacter | null;
    /** The CSS of a GUI template, whose markup is kept while CBS results stay text. Gets what CBS makes of its styles. */
    guiStyles?: Set<string>;
};

/** The supplied character contributes card fields. Only the host's context character supplies chats. */
function sharedParseArg(arg: ClientCbsParseArg): CbsParseArg {
    const { chara } = arg;
    return { ...arg, chara: typeof chara === "string" || chara?.type === "character" ? chara : undefined };
}

/** Coordinate-sensitive calls in one parse share a single optimistic transcript snapshot. */
function withChatCoordinates(arg: ClientCbsParseArg): CbsParseArg {
    const input = sharedParseArg(arg);
    let snapshot: Pick<CbsParseArg, "absoluteChatIndex" | "totalMessages"> | undefined;
    input.getChatCoordinates = () => {
        if (snapshot) return snapshot;
        const coordinates = chatCoordinates(input.chatRef ?? untrack(() => currentChatRef()));
        return (snapshot = {
            absoluteChatIndex:
                input.chatID !== undefined && input.chatID >= 0 && coordinates
                    ? coordinates.startIndex + input.chatID
                    : undefined,
            totalMessages: coordinates?.totalMessages,
        });
    };
    return input;
}

/**
 * Parses CBS for the tab. A parse for a chat (`arg.chatRef`) reads that chat's display ids
 * (`chatDisplayIds`: each bound record that exists, else the tab's selection) for its preset fields
 * and persona, not the settings views, which follow the selected chat: a caller that captured its
 * chat before an await parses for that chat.
 * Only macros using a missing whole-chat coordinate subscribe to the optimistic transcript through it.
 */
export function risuChatParser(da: string, arg: ClientCbsParseArg = {}): string {
    if (arg.chatRef) {
        const ids = chatDisplayIds(arg.chatRef);
        if (ids.presetId && ids.modelPresetId && ids.personaId) {
            return risuChatParserScoped(da, arg, ids);
        }
    }
    return parseClientCbs(clientCbsEvaluator(), da, arg);
}

function parseClientCbs(evaluator: ClientCbsEvaluator, text: string, arg: ClientCbsParseArg): string {
    if (isCbsPlainText(text)) return evaluator.risuChatParser(text, sharedParseArg(arg));
    return withParseOwner(arg, () => {
        const input = withChatCoordinates(arg);
        if (arg.guiStyles) {
            const evaluate = (source: string) => evaluator.risuChatParser(source, { ...input, plainValues: true });
            return parseGuiHtml(text, evaluate, CLIENT_CBS_LIMITS, arg.guiStyles);
        }
        return evaluator.risuChatParser(text, input);
    });
}

/** Uses the same bound preset, persona, character and chat reads as the eventual display parse. */
export function isDisplayCbsHistoryFree(text: string, arg: ClientCbsParseArg = {}): boolean {
    if (isCbsPlainText(text)) return true;
    return withParseOwner(arg, () => {
        if (arg.chatRef) {
            const ids = chatDisplayIds(arg.chatRef);
            if (ids.presetId && ids.modelPresetId && ids.personaId) {
                return isCbsHistoryFree(text, scopedCbsEvaluator(ids).host, sharedParseArg(arg));
            }
        }
        return isCbsHistoryFree(text, clientCbsEvaluator().host, sharedParseArg(arg));
    });
}

/**
 * Show a localized message when a display parse exceeds its budget; `risuChatParser` itself keeps throwing.
 * Only `CbsLimitError` is caught: the answer is `language.cbsLimitReached` with the error's message, and any
 * other error propagates.
 */
export function risuChatParserForDisplay(da: string, arg: ClientCbsParseArg = {}): string {
    try {
        return risuChatParser(da, arg);
    } catch (error) {
        if (!(error instanceof CbsLimitError)) {
            throw error;
        }
        console.warn(error);
        return language.cbsLimitReached.replace("{{reason}}", error.message);
    }
}

const scopedEvaluators = new Map<string, ClientCbsEvaluator>();

/**
 * `risuChatParser` for a frozen plugin call context (a hook's context): the preset fields read the
 * context's prompt or model preset (whichever owns the field), as do the preset-owned variable
 * defaults and module integration, and `{{user}}` and the persona prompt read the context's persona
 * (the effective one when the context was taken: the chat's bound persona, else the selected one),
 * instead of the settings views at parse time. Everything else is the tab's, as `risuChatParser`
 * reads it. A context preset, model preset, or persona that no longer exists fails the parse
 * (`PluginTargetGoneError`), as a hook's other target-bound calls do.
 */
export function risuChatParserScoped(
    da: string,
    arg: ClientCbsParseArg,
    scope: { presetId: string; modelPresetId: string; personaId: string },
): string {
    return parseClientCbs(scopedCbsEvaluator(scope), da, arg);
}

function scopedCbsEvaluator(scope: { presetId: string; modelPresetId: string; personaId: string }): ClientCbsEvaluator {
    // Every captured id is part of the key: the cached evaluator closes over its scope.
    const key = JSON.stringify([scope.presetId, scope.modelPresetId, scope.personaId]);
    let evaluator = scopedEvaluators.get(key);
    if (!evaluator) {
        const base = clientCbsHost();
        const personaOf = () => {
            const persona = settings.personas?.find((entry) => entry?.id === scope.personaId);
            if (!persona) {
                throw new PluginTargetGoneError("persona");
            }
            return persona;
        };
        const recordOf = (list: unknown, id: string, target: string) => {
            const record = (list as Record<string, unknown>[] | undefined)?.find((entry) => entry?.id === id);
            if (!record) {
                throw new PluginTargetGoneError(target);
            }
            return record;
        };
        // Every target is checked on every parse, before any text is evaluated (a gone one fails the
        // parse); the preset fields then read the context's owning preset as it is now. `{{user}}` and
        // the persona prompt come from the host functions below, not from the database.
        const scopedDb = () => {
            recordOf(settings.presets, scope.presetId, "preset");
            recordOf(settings.modelPresets, scope.modelPresetId, "model preset");
            personaOf();
            return cbsDatabase((rootKey) => scopedPresetRoot(scope, rootKey as SettingsRootKey));
        };
        evaluator = createClientCbsEvaluator({
            ...base,
            getDatabase: scopedDb,
            // The preset-owned reads (variable defaults, module integration) are the scope's too;
            // stored chat variables stay the parse's chat's.
            getChatVar: (key, chatRef) => (chatRef ? getChatVarOf(chatRef, key, scope) : getChatVar(key, scope)),
            getGlobalChatVar: (key, chatRef) =>
                chatRef ? getGlobalChatVarOf(chatRef, key, scope) : getGlobalChatVar(key, scope),
            // The calculator stays bound to the selected chat, with this parse's preset defaults.
            calcString: (text) =>
                calcStringWith(text, {
                    getChatVar: (key) => getChatVar(key, scope),
                    getGlobalChatVar: (key) => getGlobalChatVar(key, scope),
                }),
            getModules: (chatRef) => getModules(chatRef, scope),
            getModuleLorebooks: (chatRef) => getModuleLorebooks(chatRef, scope),
            getModelInfo: (id) => getModelInfo(id, scope),
            getUserName: () => personaOf().name,
            getPersonaPrompt: () => personaOf().personaPrompt,
        });
        if (scopedEvaluators.size >= 16) {
            scopedEvaluators.delete(scopedEvaluators.keys().next().value!);
        }
        scopedEvaluators.set(key, evaluator);
    }
    return evaluator;
}

export function applyMarkdownToNode(node: Node) {
    if (node.nodeType === Node.TEXT_NODE) {
        const text = node.textContent;
        if (text) {
            let markdown = renderMarkdown(md, text, undefined, true);
            if (markdown !== text) {
                const span = (node.ownerDocument ?? document).createElement("span");
                span.innerHTML = markdown;

                // inherit inline style from the parent node
                const parentStyle = (node.parentNode as HTMLElement)?.style;
                if (parentStyle) {
                    for (let i = 0; i < parentStyle.length; i++) {
                        span.style.setProperty(parentStyle[i], parentStyle.getPropertyValue(parentStyle[i]));
                    }
                }
                (node as Element)?.replaceWith(span);
                return;
            }
        }
    } else {
        for (const child of node.childNodes) {
            applyMarkdownToNode(child);
        }
    }
}
