import type { groupChat } from "../database.ts";
import { withoutHiddenCalls } from "./comments.ts";
import {
    CbsLimitError,
    checkCbsClock,
    createCbsBudget,
    enterCbsParse,
    leaveCbsParse,
    replaceAllBound,
    spendCbsWork,
    type CbsBudget,
    type CbsLimits,
} from "./limits.ts";
import { registerCBS } from "./registry.ts";
import type { CBSRegisterArg, CbsConditions, CbsDatabase, RegisterCallback, matcherArg } from "./types.ts";

/**
 * The CBS evaluator, shared by the client and the server: the `{{...}}` loop, block statements
 * (`#if`, `#when`, `#each`, `#func`, ...), and the registry's functions. The application state
 * comes only through `CbsHost` (the registry's globals apply here too, and `dateTimeFormat` uses
 * the runtime's timezone); an evaluator registers the functions at its first function call (`matcher`).
 *
 * A parse first rewrites `<user>`, `<char>`, and `<bot>` (any case) to their `{{...}}` calls, then scans once:
 * - Nested `{{...}}` evaluate innermost first. A `{{#...}}` opens a block that a `{{/...}}` closes. While the body
 *   of a false `#if`, `#pure`, `#pure_display`, `#each`, `#func`, or `#escape` is scanned, ordinary calls are
 *   not evaluated, but a `call::` of a function already defined still runs, side effects included.
 *   `{#...#}` is the legacy `if`. Syntax left open at the end is put back as text, not byte for byte (an open
 *   block's opener is lost: `{{#if 1}}x` answers `<x`).
 * - `{{#func name args}}...{{/func}}` defines a function for this parse and its `call::` children;
 *   `{{call::name::a::b}}` substitutes `{{arg::0}}` (the name), `{{arg::1}}`, ... and parses the result.
 * - Any other call goes to `matcher`: `{{? expr}}` is `CbsHost.calcString`; else the body splits on `::` when its
 *   first colon is doubled, else on `:`, and the name (lowercased; whitespace, `_`, and `-` removed) selects the
 *   callback. A call with no callback stays literal, including `{{// ...}}` and the asset macros, which the
 *   registry lists as `doc_only` (`{{// ...}}` is not removed here, and calls nested in it still run; the
 *   renderer expands the asset macros).
 * - A callback's `{ text, var }` replaces the parse's temporary variables; `{{return::x}}` sets
 *   `__force_return__`, and the parse answers `__return__` at once (in a `call::` child, what the call inserts).
 *
 * A host with `limits` (`limits.ts`: the client and server) gets a bounded evaluator: a top-level
 * `risuChatParser` call that reaches a limit throws `CbsLimitError`. Without `limits` nothing is
 * counted and the results are the same.
 */

/**
 * `CBSRegisterArg` (`types.ts`) without the parts the evaluator supplies itself (`registerFunction`,
 * `risuChatParser`, `makeArray`, `parseArray`, `parseDict`, `dateTimeFormat`, `spend`), plus optional limits.
 */
export type CbsHost = Omit<
    CBSRegisterArg,
    "registerFunction" | "risuChatParser" | "makeArray" | "parseArray" | "parseDict" | "dateTimeFormat" | "spend"
> & {
    /** Limits on evaluation; the client and server both supply them. */
    limits?: CbsLimits;
};

export type CbsParseArg = {
    chatID?: number;
    absoluteChatIndex?: number;
    totalMessages?: number;
    getChatCoordinates?: matcherArg["getChatCoordinates"];
    db?: CbsDatabase;
    chara?: matcherArg["chara"] | groupChat;
    rmVar?: boolean;
    var?: { [key: string]: string };
    tokenizeAccurate?: boolean;
    consistantChar?: boolean;
    visualize?: boolean;
    /**
     * The result replaces the stored text, so `{{comment::...}}` and `{{hidden_key::...}}` stay in it: the chat
     * display and the lore scan read them there. Like `visualize`, it does not reach a text that a macro inserts.
     */
    forStorage?: boolean;
    role?: string;
    runVar?: boolean;
    functions?: Map<string, { data: string; arg: string[] }>;
    /**
     * The depth of this parse's caller: a parse runs at one more, and one past 20 answers
     * `ERROR: Call stack limit reached` without evaluating its text. A child (`call::`, or a callback's
     * `risuChatParser` with the caller's `matcherArg`) reads its caller's depth; no parse writes the depth into
     * the argument it was given, so sibling `call::` and `history` parses do not add up: only nesting counts.
     */
    callStack?: number;
    cbsConditions?: CbsConditions;
    /** The chat this parse runs for (default: the selected chat); see `matcherArg.chatRef`. */
    chatRef?: { chaId: string; chatId: string } | null;
    noteLorebook?: matcherArg["noteLorebook"];
    /**
     * What a macro or `#code` gives, an entry of `#each` and an argument of `call::` stay text. Chat HTML needs it, as
     * its own tags stand in the evaluated text. Without it such a text can be read again as a part of the source, as in
     * RisuAI: CBS in an entry or an argument runs, `$&`, `$$`, `` $` `` and `$'` in it mean what they do for `replaceAll`,
     * and in a `#when` written in one line an `{{:else}}` or a line break from any value counts as the template's.
     * The result has other signs for the braces of such a text until `showCbs`. So a tag in it is one of the template
     * that CBS has left as text.
     */
    plainValues?: boolean;
};

type Evaluator = {
    host: CbsHost;
    matchers: Map<string, RegisterCallback>;
    registered: boolean;
    budget: CbsBudget | null;
};

export type CbsEvaluator = {
    risuChatParser: (da: string, arg?: CbsParseArg) => string;
};

/**
 * An evaluator over `host`: its own function map (filled from `registerCBS` at its first function call, so a
 * parse of plain text registers nothing) and, with
 * `host.limits`, its own budget, which a top-level `risuChatParser` call starts over and its nested parses share.
 */
export function createCbsEvaluator(host: CbsHost): CbsEvaluator {
    const ev: Evaluator = {
        host,
        matchers: new Map(),
        registered: false,
        budget: host.limits ? createCbsBudget(host.limits) : null,
    };
    return { risuChatParser: (da, arg = {}) => parse(ev, da, arg) };
}

function ensureRegistered(ev: Evaluator): void {
    if (ev.registered) {
        return;
    }
    registerCBS({
        ...ev.host,
        registerFunction: (arg) => {
            const callback = arg.callback;
            if (callback === "doc_only") {
                return;
            }
            for (const name of [arg.name, ...arg.alias]) {
                ev.matchers.set(name, callback);
            }
        },
        risuChatParser: (text, arg) => parse(ev, text, arg as CbsParseArg),
        makeArray,
        parseArray,
        parseDict,
        dateTimeFormat,
        spend: (units) => {
            if (ev.budget) {
                spendCbsWork(ev.budget, typeof units === "function" ? units() : units);
            }
        },
    });
    ev.registered = true;
}

const replacements = [
    "{", //0xE9B8
    "}", //0xE9B9
    "(", //0xE9BA
    ")", //0xE9BB
    "&lt;", //0xE9BC
    "&gt;", //0xE9BD
    ":", //0xE9BE
    ";", //0xE9BF
];

/**
 * Turns the private-use characters U+E9B8 to U+E9BF back into `{`, `}`, `(`, `)`, `&lt;`, `&gt;`, `:`, and `;`
 * (`risuEscape` makes only the first four; the registry's `displayescaped...` functions make all eight).
 */
export function risuUnescape(text: string) {
    return text.replace(/[\uE9b8-\uE9bf]/g, (f) => {
        const index = f.charCodeAt(0) - 0xe9b8;
        return replacements[index];
    });
}

/** Hides `{`, `}`, `(`, and `)` from the scanner as U+E9B8 to U+E9BB (`#escape`); `risuUnescape` restores them. */
export function risuEscape(text: string) {
    return text.replace(/[{}()]/g, (f) => {
        switch (f) {
            case "{":
                return "\uE9B8";
            case "}":
                return "\uE9B9";
            case "(":
                return "\uE9BA";
            case ")":
                return "\uE9BB";
            default:
                return f;
        }
    });
}

const signs = "{}#<$";

/**
 * A value without the signs by which the evaluator reads CBS, `<user>` or a `$` pattern (`plainValues`): U+FDD1 to U+FDD5
 * stand for them. A U+FEFF, which `trim` takes for white space, tells its line breaks from the template's.
 */
const hideCbs = (value: string) =>
    value.replace(/[{}#<$\n]/g, (sign) =>
        sign === "\n" ? "\ufeff\n" : String.fromCharCode(0xfdd1 + signs.indexOf(sign)),
    );
export const showCbs = (text: string) =>
    text.replace(/[\ufeff\ufdd1-\ufdd5]/g, (sign) => signs[sign.charCodeAt(0) - 0xfdd1] ?? "");
const sameText = (text: string) => text;

function matcher(
    ev: Evaluator,
    p1: string,
    matcherArg: matcherArg,
    vars: { [key: string]: string } | null = null,
):
    | {
          text: string;
          var: { [key: string]: string };
      }
    | string
    | null {
    ensureRegistered(ev);

    try {
        if (p1.startsWith("? ")) {
            const substring = p1.substring(2);
            return ev.host.calcString(substring).toString();
        }
        const colonIndex = p1.indexOf(":");
        let splited: string[];
        if (colonIndex !== -1 && p1[colonIndex + 1] === ":") {
            splited = p1.split("::");
        } else {
            splited = p1.split(":");
        }
        const name = splited[0].toLocaleLowerCase().replace(/[\s_-]/g, "");
        const args = splited.slice(1);
        const callback = ev.matchers.get(name);
        if (callback) {
            return callback(p1, matcherArg, args, vars);
        }
    } catch (error) {
        // A function's failure leaves its literal text; a reached limit ends the evaluation.
        if (error instanceof CbsLimitError) {
            throw error;
        }
    }

    return null;
}

export const dateTimeFormat = (main: string, time = 0) => {
    const date = time === 0 ? new Date() : new Date(time);
    if (!main) {
        return "";
    }
    if (main.startsWith(":")) {
        main = main.substring(1);
    }
    if (main.length > 300) {
        return "";
    }
    // Invalid timestamps must still fail numeric-only formats so the matcher keeps the call literal.
    if (Number.isNaN(date.getTime())) throw new RangeError("Invalid time value");
    const replaceName = (token: string, options: Intl.DateTimeFormatOptions) => {
        if (main.includes(token)) main = main.replaceAll(token, Intl.DateTimeFormat("en", options).format(date));
    };
    main = main
        .replace(/YYYY/g, date.getFullYear().toString())
        .replace(/YY/g, date.getFullYear().toString().substring(2));
    replaceName("MMMM", { month: "long" });
    replaceName("MMM", { month: "short" });
    main = main
        .replace(/MM/g, (date.getMonth() + 1).toString().padStart(2, "0"))
        .replace(
            /DDDD/g,
            Math.floor(
                (date.getTime() - new Date(date.getFullYear(), 0, 0).getTime()) / (1000 * 60 * 60 * 24),
            ).toString(),
        )
        .replace(/DD/g, date.getDate().toString().padStart(2, "0"));
    replaceName("dddd", { weekday: "long" });
    replaceName("ddd", { weekday: "short" });
    return main
        .replace(/HH/g, date.getHours().toString().padStart(2, "0"))
        .replace(/hh/g, (date.getHours() % 12 || 12).toString().padStart(2, "0"))
        .replace(/mm/g, date.getMinutes().toString().padStart(2, "0"))
        .replace(/ss/g, date.getSeconds().toString().padStart(2, "0"))
        .replace(/X/g, Math.floor(date.getTime() / 1000).toString())
        .replace(/x/g, date.getTime().toString())
        .replace(/A/g, date.getHours() >= 12 ? "PM" : "AM");
};

const legacyBlockMatcher = (p1: string, show: (text: string) => string) => {
    const bn = p1.indexOf("\n");

    if (bn === -1) {
        return null;
    }

    const logic = show(p1.substring(0, bn));
    const content = p1.substring(bn + 1);
    const statement = logic.split(" ", 2);

    switch (statement[0]) {
        case "if": {
            if (["", "0", "-1"].includes(statement[1])) {
                return "";
            }

            return content.trim();
        }
    }

    return null;
};

type blockMatch =
    | "ignore"
    | "parse"
    | "nothing"
    | "ifpure"
    | "pure"
    | "each"
    | "function"
    | "pure-display"
    | "normalize"
    | "escape"
    | "newif"
    | "newif-falsy";

/** A JSON array, or else the text split on `§` (the legacy array form). */
export function parseArray(p1: string): unknown[] {
    try {
        const arr = JSON.parse(p1);
        if (Array.isArray(arr)) {
            return arr;
        }
        return p1.split("§");
    } catch (error) {
        return p1.split("§");
    }
}

/** A #each slot uses "undefined" for values without JSON text, including a host's nesting overflow. */
function eachSlotText(value: unknown): string {
    if (typeof value === "string") return value;
    try {
        return JSON.stringify(value) ?? "undefined";
    } catch (error) {
        // Some engines parse deeper JSON than they can serialize. Keep the remaining iterations.
        if (!(error instanceof RangeError)) throw error;
        return "undefined";
    }
}

export function parseDict(p1: string): { [key: string]: unknown } {
    try {
        return JSON.parse(p1);
    } catch (error) {
        return {};
    }
}

/**
 * JSON with each direct string element's `::` written as `\u003A\u003A`, so that element cannot split a call's
 * arguments; strings nested in an object or array element keep their `::`.
 */
export function makeArray(p1: unknown[]): string {
    let copied: unknown[] | null = null;
    for (let i = 0; i < p1.length; i++) {
        const f = p1[i];
        if (typeof f === "string" && f.includes("::")) {
            if (!copied) {
                copied = p1.slice();
            }
            copied[i] = f.replace(/::/g, "\\u003A\\u003A");
        }
    }
    return JSON.stringify(copied ?? p1);
}

function blockStartMatcher(
    ev: Evaluator,
    p1: string,
    matcherArg: matcherArg,
): { type: blockMatch; type2?: string; funcArg?: string[]; mode?: string } {
    const readVar = (key: string) => ev.host.getChatVar(key, matcherArg.chatRef);
    const readGlobalVar = (key: string) => ev.host.getGlobalChatVar(key, matcherArg.chatRef);
    if (p1.startsWith("#if") || p1.startsWith("#if_pure ")) {
        const statement = p1.split(" ", 2);
        const state = statement[1];
        if (state === "true" || state === "1") {
            return {
                type: p1.startsWith("#if_pure") ? "ifpure" : "parse",
            };
        }
        return { type: "ignore" };
    }

    if (p1.startsWith("#when")) {
        if (p1.startsWith("#when ")) {
            const statement = p1.split(" ", 2);
            const state = statement[1];
            return { type: state === "true" || state === "1" ? "newif" : "newif-falsy" };
        } else if (p1.startsWith("#when::")) {
            const statement = p1.split("::").slice(1);
            if (statement.length === 1) {
                const state = statement[0];
                return { type: state === "true" || state === "1" ? "newif" : "newif-falsy" };
            }
            let mode: "normal" | "keep" | "legacy" = "normal";

            const isTruthy = (s: string) => {
                return s === "true" || s === "1";
            };
            while (statement.length > 1) {
                const condition = statement.pop()!;
                const operator = statement.pop()!;
                switch (operator) {
                    case "not": {
                        if (isTruthy(condition)) {
                            statement.push("0");
                        } else {
                            statement.push("1");
                        }
                        break;
                    }
                    case "keep": {
                        mode = "keep";
                        statement.push(condition);
                        break;
                    }
                    case "legacy": {
                        mode = "legacy";
                        statement.push(condition);
                        break;
                    }
                    case "and": {
                        const condition2 = statement.pop()!;
                        if (isTruthy(condition) && isTruthy(condition2)) {
                            statement.push("1");
                        } else {
                            statement.push("0");
                        }
                        break;
                    }
                    case "or": {
                        const condition2 = statement.pop()!;
                        if (isTruthy(condition) || isTruthy(condition2)) {
                            statement.push("1");
                        } else {
                            statement.push("0");
                        }
                        break;
                    }
                    case "is": {
                        const condition2 = statement.pop()!;
                        if (condition === condition2) {
                            statement.push("1");
                        } else {
                            statement.push("0");
                        }
                        break;
                    }
                    case "isnot": {
                        const condition2 = statement.pop()!;
                        if (condition !== condition2) {
                            statement.push("1");
                        } else {
                            statement.push("0");
                        }
                        break;
                    }
                    case "var": {
                        const variable = readVar(condition);
                        if (isTruthy(variable)) {
                            statement.push("1");
                        } else {
                            statement.push("0");
                        }
                        break;
                    }
                    case "toggle": {
                        const variable = readGlobalVar("toggle_" + condition);
                        if (isTruthy(variable)) {
                            statement.push("1");
                        } else {
                            statement.push("0");
                        }
                        break;
                    }
                    case "vis": {
                        //vis = variable is
                        const variable = readVar(statement.pop()!);
                        if (variable === condition) {
                            statement.push("1");
                        } else {
                            statement.push("0");
                        }
                        break;
                    }
                    case "visnot": {
                        //visnot = variable is not
                        const variable = readVar(statement.pop()!);
                        if (variable !== condition) {
                            statement.push("1");
                        } else {
                            statement.push("0");
                        }
                        break;
                    }
                    case "tis": {
                        //tis = toggle is
                        const variable = readGlobalVar("toggle_" + statement.pop()!);
                        if (variable === condition) {
                            statement.push("1");
                        } else {
                            statement.push("0");
                        }
                        break;
                    }
                    case "tisnot": {
                        //tisnot = toggle is not
                        const variable = readGlobalVar("toggle_" + statement.pop()!);
                        if (variable !== condition) {
                            statement.push("1");
                        } else {
                            statement.push("0");
                        }
                        break;
                    }
                    case ">": {
                        const condition2 = statement.pop()!;
                        if (parseFloat(condition2) > parseFloat(condition)) {
                            statement.push("1");
                        } else {
                            statement.push("0");
                        }
                        break;
                    }
                    case "<": {
                        const condition2 = statement.pop()!;
                        if (parseFloat(condition2) < parseFloat(condition)) {
                            statement.push("1");
                        } else {
                            statement.push("0");
                        }
                        break;
                    }
                    case ">=": {
                        const condition2 = statement.pop()!;
                        if (parseFloat(condition2) >= parseFloat(condition)) {
                            statement.push("1");
                        } else {
                            statement.push("0");
                        }
                        break;
                    }
                    case "<=": {
                        const condition2 = statement.pop()!;
                        if (parseFloat(condition2) <= parseFloat(condition)) {
                            statement.push("1");
                        } else {
                            statement.push("0");
                        }
                        break;
                    }
                    default: {
                        if (isTruthy(condition)) {
                            statement.push("1");
                        } else {
                            statement.push("0");
                        }
                        break;
                    }
                }
            }

            const finalCondition = statement[0];
            if (isTruthy(finalCondition)) {
                switch (mode) {
                    case "keep": {
                        return { type: "newif", type2: "keep" };
                    }
                    case "legacy": {
                        return { type: "parse" };
                    }
                    default: {
                        return { type: "newif" };
                    }
                }
            } else {
                switch (mode) {
                    case "keep": {
                        return { type: "newif-falsy", type2: "keep" };
                    }
                    case "legacy": {
                        return { type: "ignore" };
                    }
                    default: {
                        return { type: "newif-falsy" };
                    }
                }
            }
        } else {
            return { type: "newif-falsy" };
        }
    }
    if (p1 === "#pure") {
        return { type: "pure" };
    }
    if (p1 === "#pure_display" || p1 === "#puredisplay") {
        return { type: "pure-display" };
    }
    if (p1 === "#code") {
        return { type: "normalize" };
    }
    if (p1.startsWith("#escape")) {
        const t2 = p1.substring(7).trim();
        const mode = t2 === "::keep" ? "keep" : undefined;
        return { type: "escape", mode };
    }
    if (p1.startsWith("#each")) {
        let t2 = p1.substring(5).trim();
        let mode: string | undefined;
        if (t2.startsWith("::keep ")) {
            mode = "keep";
            t2 = t2.substring(7).trim();
        }
        if (t2.startsWith("as ")) {
            t2 = t2.substring(3).trim();
        }
        return { type: "each", type2: t2, mode };
    }
    if (p1.startsWith("#func")) {
        const statement = p1.split(" ");
        if (statement.length > 1) {
            return { type: "function", funcArg: statement.slice(1) };
        }
    }

    return { type: "nothing" };
}

function trimLines(p1: string, plainValues?: boolean) {
    return p1
        .split("\n")
        .map((v) => {
            // An empty line of a value keeps its sign.
            return v.trimStart() || (plainValues && v.endsWith("\ufeff") ? "\ufeff" : "");
        })
        .join("\n")
        .trim();
}

function blockEndMatcher(
    p1: string,
    type: { type: blockMatch; type2?: string; mode?: string },
    matcherArg: matcherArg,
    plainValues?: boolean,
): string {
    const p1Trimmed = p1.trim();
    switch (type.type) {
        case "pure":
        case "pure-display":
        case "function": {
            return p1Trimmed;
        }
        case "parse": {
            return trimLines(p1Trimmed, plainValues);
        }
        case "each": {
            if (type.mode === "keep") {
                return p1;
            }
            return trimLines(p1Trimmed, plainValues);
        }
        case "ifpure": {
            return p1;
        }
        case "newif":
        case "newif-falsy": {
            // Where only a value that stays text brings line breaks, an else in the line of the block is still one.
            if (plainValues && p1.includes("\n") && !/(?<!\ufeff)\n/.test(p1)) {
                p1 = p1.replace("{{:else}}", "\n{{:else}}\n");
            }
            const lines = p1.split("\n");

            // A comment or hidden key kept for storage brings its own line breaks into a block written in one line.
            if (lines.length === 1 || (matcherArg.storing?.() && !withoutHiddenCalls(p1).includes("\n"))) {
                const elseIndex = p1.indexOf("{{:else}}");
                if (elseIndex !== -1) {
                    if (type.type === "newif") {
                        return p1.substring(0, elseIndex);
                    }
                    if (type.type === "newif-falsy") {
                        return p1.substring(elseIndex + 9);
                    }
                } else {
                    if (type.type === "newif") {
                        return p1;
                    }
                    if (type.type === "newif-falsy") {
                        return "";
                    }
                }
            }

            const elseLine = lines.findIndex((v) => {
                return v.trim() === "{{:else}}";
            });

            if (elseLine !== -1 && type.type === "newif") {
                lines.splice(elseLine); //else line and everything after it is removed
            }
            if (elseLine !== -1 && type.type === "newif-falsy") {
                lines.splice(0, elseLine + 1); //everything before else line is removed
            }
            if (elseLine === -1 && type.type === "newif-falsy") {
                return "";
            }

            if (type.type2 !== "keep") {
                // The blank lines at both ends go (by index: `shift` in a loop is quadratic).
                let start = 0;
                while (start < lines.length && lines[start].trim() === "") {
                    start++;
                }
                let end = lines.length;
                while (end > start && lines[end - 1].trim() === "") {
                    end--;
                }
                return lines.slice(start, end).join("\n");
            }
            return lines.join("\n");
        }

        case "normalize": {
            const hide = plainValues ? hideCbs : sameText;
            return (plainValues ? p1Trimmed.replaceAll("\ufeff", "") : p1Trimmed)
                .trim()
                .replaceAll("\n", "")
                .replaceAll("\t", "")
                .replaceAll(/\\u([0-9A-Fa-f]{4})/g, (match, p1) => {
                    return hide(String.fromCharCode(parseInt(p1, 16)));
                })
                .replaceAll(/\\(.)/g, (match, p1) => {
                    switch (p1) {
                        case "n":
                            return hide("\n");
                        case "r":
                            return "\r";
                        case "t":
                            return "\t";
                        case "b":
                            return "\b";
                        case "f":
                            return "\f";
                        case "v":
                            return "\v";
                        case "a":
                            return "\a";
                        case "x":
                            return "\x00";
                        default:
                            return p1;
                    }
                });
        }
        case "escape": {
            return risuEscape(type.mode === "keep" ? p1 : p1Trimmed);
        }
        default: {
            return "";
        }
    }
}

/** A parse under the evaluator's budget, if it has one: nested parses share the outermost one's. */
function parse(ev: Evaluator, da: string, arg: CbsParseArg = {}): string {
    const budget = ev.budget;
    if (!budget) {
        return parseText(ev, da, arg, null);
    }
    enterCbsParse(budget);
    try {
        // Every character costs a unit, so a text longer than what is left cannot finish.
        if (da.length > budget.limits.maxWork - budget.work) {
            throw new CbsLimitError("work", budget.limits);
        }
        const result = parseText(ev, da, arg, budget);
        checkCbsClock(budget);
        // Whatever built it: a result is never longer than the work one parse may spend.
        if (result.length > budget.limits.maxWork) {
            throw new CbsLimitError("work", budget.limits);
        }
        return result;
    } finally {
        leaveCbsParse(budget);
    }
}

/** Text with no CBS constructs; must stay in step with parseText's scanner. */
export function isCbsPlainText(text: string): boolean {
    return !text.includes("{{") && !text.includes("{#") && (!text.includes("<") || !/<(user|char|bot)>/i.test(text));
}

function spendPlainWork(budget: CbsBudget, length: number): void {
    let remaining = length;
    while (remaining > 0) {
        const units = Math.min(remaining, Math.max(1, Math.ceil(budget.nextClock - budget.work)));
        spendCbsWork(budget, units);
        remaining -= units;
    }
}

const isPureBlockType = (type: blockMatch): boolean =>
    type === "ignore" ||
    type === "pure" ||
    type === "each" ||
    type === "function" ||
    type === "pure-display" ||
    type === "escape";

const canFormDelimiter = (last: number, first: number): boolean =>
    (last === 123 && (first === 123 || first === 35)) || ((last === 125 || last === 35) && first === 125);

function parseText(ev: Evaluator, da: string, arg: CbsParseArg, budget: CbsBudget | null): string {
    const chatID = arg.chatID ?? -1;
    const db = arg.db ?? ev.host.getDatabase();
    const aChara = arg.chara;
    // The client starts it as `null`; `matcherArg.chara` is typed for the values it ends with.
    let chara = null as unknown as matcherArg["chara"];

    if (aChara && (typeof aChara === "string" || aChara.type === "character")) {
        chara = aChara;
    }
    if (arg.tokenizeAccurate) {
        const db = arg.db ?? ev.host.getDatabase();
        const selchar = chara ?? db.characters[ev.host.getSelectedCharID()];
        if (!selchar) {
            chara = "bot";
        }
    }

    const callStack = (arg.callStack ?? 0) + 1;
    if (callStack > 20) {
        return "ERROR: Call stack limit reached";
    }

    // Keep the host's scope checks above. Plain text needs no scanner state or rebuilt string,
    // but still costs one unit per code unit, including in a nested parse with work already spent.
    if (typeof da === "string" && isCbsPlainText(da)) {
        if (budget) {
            spendPlainWork(budget, da.length);
        }
        return da;
    }

    let pointer = 0;
    // Tail-based frame stack: the active frame is `nested[nested.length - 1]`.
    const nested: string[] = [""];
    // The kind of each open frame, indexed by `nested.length` after its push. A read past the capacity is no kind.
    let stackType = new Uint8Array(512);
    const setStackType = (type: number) => {
        if (nested.length >= stackType.length) {
            const grown = new Uint8Array(stackType.length * 2);
            grown.set(stackType);
            stackType = grown;
        }
        stackType[nested.length] = type;
    };
    let pureModeDepth = 0;
    let blockNestType: Map<
        number,
        {
            type: blockMatch;
            type2?: string;
            funcArg?: string[];
            mode?: string;
        }
    > | null = null;
    let tempVar: { [key: string]: string } = {};
    let functions: Map<
        string,
        {
            data: string;
            arg: string[];
        }
    > | null = arg.functions ?? null;
    let tailStack: string[] | null = null;
    let virtualDaLength = 0;

    const matcherObj = {
        chatID: chatID,
        absoluteChatIndex: arg.absoluteChatIndex,
        totalMessages: arg.totalMessages,
        getChatCoordinates: arg.getChatCoordinates,
        chara: chara,
        rmVar: arg.rmVar ?? false,
        db: db,
        var: arg.var ?? null,
        tokenizeAccurate: arg.tokenizeAccurate ?? false,
        displaying: arg.visualize ?? false,
        /**
         * Not in the arguments of another call: a literal call's colons would split them. A function and no getter,
         * with which V8 would keep the working memory of every text until a full garbage collection.
         */
        storing: () => arg.forStorage === true && !stackType.subarray(2, nested.length + 1).includes(1),
        role: arg.role,
        runVar: arg.runVar ?? false,
        consistantChar: arg.consistantChar ?? false,
        cbsConditions: arg.cbsConditions ?? {},
        chatRef: arg.chatRef ?? null,
        noteLorebook: arg.noteLorebook,
        callStack,
        getNested: () => {
            return nested.length === 1 ? nested : nested.slice().reverse();
        },
        setNestedRoot: (val: string) => {
            nested[nested.length - 1] = val;
        },
    };

    if (da.includes("<")) {
        da = da.replace(/\<(user|char|bot)\>/gi, "{{$1}}");
    }
    virtualDaLength = da.length;

    const [hide, show] = arg.plainValues ? [hideCbs, showCbs] : [sameText, sameText];

    while (pointer < da.length) {
        const start = pointer;
        const scanEnd = budget
            ? Math.min(da.length, pointer + Math.max(1, Math.ceil(budget.nextClock - budget.work)))
            : da.length;
        const canClose = nested.length > 1 && stackType[nested.length] === 1;
        if (canClose) {
            while (pointer < scanEnd) {
                const code = da.charCodeAt(pointer);
                if (code === 123 /* { */) {
                    const next = da.charCodeAt(pointer + 1);
                    if (next === 123 || next === 35) break;
                } else if ((code === 125 /* } */ || code === 35) /* # */ && da.charCodeAt(pointer + 1) === 125) {
                    break;
                }
                pointer++;
            }
        } else {
            const hasWindow = scanEnd < da.length;
            const search = hasWindow ? da.slice(pointer, scanEnd) : da;
            const offset = hasWindow ? pointer : 0;
            while (pointer < scanEnd) {
                const found = search.indexOf("{", pointer - offset);
                if (found === -1) {
                    pointer = scanEnd;
                    break;
                }
                const brace = found + offset;
                const next = da.charCodeAt(brace + 1);
                if (next === 123 /* { */ || next === 35 /* # */) {
                    pointer = brace;
                    break;
                }
                pointer = brace + 1;
            }
        }
        if (pointer > start) {
            if (budget) {
                spendCbsWork(budget, pointer - start);
            }
            nested[nested.length - 1] += start === 0 && pointer === da.length ? da : da.slice(start, pointer);
            if (pointer === scanEnd) {
                if (pointer >= da.length && tailStack && tailStack.length > 0) {
                    da = tailStack.pop()!;
                    pointer = 0;
                }
                continue;
            }
        }
        if (budget) {
            spendCbsWork(budget, 1);
        }
        switch (da.charCodeAt(pointer)) {
            case 123 /* { */: {
                pointer++;
                nested.push("");
                setStackType(1);
                if (budget) {
                    // Keep the depth charge so huge unclosed inputs still stop at maxWork.
                    spendCbsWork(budget, nested.length >> 8);
                    checkCbsClock(budget);
                }
                break;
            }
            case 35 /* # */: {
                //legacy if statement, deprecated
                pointer++;
                const dat = nested.pop()!;
                const mc = legacyBlockMatcher(dat, show);
                nested[nested.length - 1] += mc ?? `{#${dat}#}`;
                break;
            }
            case 125 /* } */: {
                pointer++;
                const dat = nested.pop()!;
                if (budget) {
                    checkCbsClock(budget);
                }
                if (dat.startsWith("#") || dat.startsWith(":")) {
                    if (pureModeDepth > 0) {
                        nested[nested.length - 1] += `{{${dat}}}`;
                        if (dat !== ":else") {
                            nested.push("");
                            setStackType(6);
                        }
                        break;
                    }
                    const matchResult = blockStartMatcher(ev, show(dat), matcherObj);
                    if (matchResult.type === "nothing") {
                        nested[nested.length - 1] += `{{${dat}}}`;
                        break;
                    } else {
                        nested.push("");
                        setStackType(5);
                        (blockNestType ??= new Map()).set(nested.length, matchResult);
                        if (isPureBlockType(matchResult.type)) {
                            pureModeDepth++;
                        }
                        break;
                    }
                }
                if (dat.startsWith("/") && !dat.startsWith("//")) {
                    if (stackType[nested.length] === 5) {
                        const blockType = blockNestType!.get(nested.length)!;
                        if (isPureBlockType(blockType.type)) {
                            pureModeDepth--;
                        }
                        blockNestType!.delete(nested.length);
                        const dat2 = nested.pop()!;
                        const matchResult = blockEndMatcher(dat2, blockType, matcherObj, arg.plainValues);
                        if (blockType.type === "each") {
                            const asIndex = blockType.type2!.lastIndexOf(" as ");
                            let sub = blockType.type2!.substring(asIndex + 4).trim();
                            let array = parseArray(blockType.type2!.substring(0, asIndex));
                            if (asIndex === -1) {
                                //compability mode
                                const subind = blockType.type2!.lastIndexOf(" ");
                                if (subind === -1) {
                                    break;
                                }
                                sub = blockType.type2!.substring(subind + 1);
                                array = parseArray(blockType.type2!.substring(0, subind));
                            }
                            let added = "";
                            const slot = `{{slot::${sub}}}`;
                            for (let i = 0; i < array.length; i++) {
                                const value = hide(eachSlotText(array[i]));
                                if (budget) {
                                    spendCbsWork(budget, 1 + replaceAllBound(matchResult, slot, value));
                                }
                                added += matchResult.replaceAll(slot, value);
                            }
                            const inserted = blockType.mode === "keep" ? added : added.trim();
                            virtualDaLength += inserted.length;
                            if (inserted.length > 0) {
                                const restStart = pointer + 1;
                                const lastCode = inserted.charCodeAt(inserted.length - 1);
                                if (restStart < da.length) {
                                    const rest = da.slice(restStart);
                                    if (canFormDelimiter(lastCode, rest.charCodeAt(0))) {
                                        da = inserted + rest;
                                    } else {
                                        (tailStack ??= []).push(rest);
                                        da = inserted;
                                    }
                                } else if (
                                    tailStack &&
                                    tailStack.length > 0 &&
                                    canFormDelimiter(lastCode, tailStack[tailStack.length - 1].charCodeAt(0))
                                ) {
                                    da = inserted + tailStack.pop()!;
                                } else {
                                    da = inserted;
                                }
                                pointer = -1;
                            }
                            if (budget) {
                                // Keep charging the equivalent spliced text length.
                                spendCbsWork(budget, virtualDaLength >> 7);
                                checkCbsClock(budget);
                            }
                            break;
                        }
                        if (blockType.type === "function") {
                            (functions ??= new Map()).set(blockType.funcArg![0], {
                                data: matchResult,
                                arg: blockType.funcArg!.slice(1),
                            });
                            break;
                        }
                        if (blockType.type === "pure-display") {
                            if (budget) {
                                // The escapes double the braces at most.
                                spendCbsWork(budget, matchResult.length);
                            }
                            nested[nested.length - 1] += matchResult
                                .replaceAll("{{", "\\{\\{")
                                .replaceAll("}}", "\\}\\}");
                            break;
                        }
                        if (matchResult === "") {
                            break;
                        }
                        nested[nested.length - 1] += matchResult;
                        break;
                    }
                    if (stackType[nested.length] === 6) {
                        const sft = nested.pop()!;
                        nested[nested.length - 1] += sft + `{{${dat}}}`;
                        break;
                    }
                }
                if (dat.startsWith("call::")) {
                    const argData = dat.split("::").slice(1);
                    const funcName = argData[0];
                    const func = functions?.get(funcName);
                    if (func) {
                        let data = func.data;
                        for (let i = 0; i < argData.length; i++) {
                            if (budget) {
                                spendCbsWork(budget, replaceAllBound(data, `{{arg::${i}}}`, argData[i]));
                            }
                            data = data.replaceAll(`{{arg::${i}}}`, argData[i]);
                        }
                        nested[nested.length - 1] += parse(ev, data, {
                            ...arg,
                            forStorage: matcherObj.storing(),
                            functions: functions!,
                            callStack,
                        });
                        break;
                    }
                }
                const mc = pureModeDepth > 0 ? null : matcher(ev, show(dat), matcherObj, tempVar);
                if (budget && mc) {
                    spendCbsWork(budget, typeof mc === "string" ? mc.length : (mc.text?.length ?? 0));
                    checkCbsClock(budget);
                }
                if (!mc && mc !== "") {
                    nested[nested.length - 1] += `{{${dat}}}`;
                } else if (typeof mc === "string") {
                    nested[nested.length - 1] += hide(mc);
                } else {
                    nested[nested.length - 1] += hide(mc.text);
                    tempVar = mc.var;
                    if (tempVar["__force_return__"]) {
                        return hide(tempVar["__return__"] ?? "null");
                    }
                }
                break;
            }
        }
        pointer++;
        while (pointer >= da.length && tailStack && tailStack.length > 0) {
            da = tailStack.pop()!;
            pointer = 0;
        }
    }
    if (nested.length === 1) {
        return nested[0];
    }
    const parts: string[] = [];
    while (nested.length > 1) {
        if (budget) {
            // Keep the depth charge so huge unclosed inputs still stop at maxWork.
            spendCbsWork(budget, 1 + (nested.length >> 8));
        }
        const prefix = stackType[nested.length] === 1 ? "{{" : "<";
        parts.push(prefix + nested.pop());
    }
    parts.push(nested[0]);
    return parts.reverse().join("");
}
