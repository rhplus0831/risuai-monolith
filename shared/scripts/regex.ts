import { withoutHiddenCalls } from "../cbs/comments.ts";
import { isCbsPlainText } from "../cbs/evaluator.ts";
import type { customscript } from "../database.ts";

/**
 * The regex script engine run by the server's script workers in `server/src/scripts/worker.ts`.
 * It writes nothing itself: `@@emo` and `@@inject` go to `applyEffect` where they match, inside
 * that script's `try`, so a later script's CBS reads the effect's write and a throwing sink skips
 * the rest of that script only. The engine returns the final text.
 * Lua edit hooks, the display trigger, plugin handlers, and dynamic assets stay with the caller.
 */

export type RegexScriptMode = "editinput" | "editoutput" | "editprocess" | "editdisplay";

export type RegexScriptEffect =
    /** An `@@emo <name>` script matched. */
    | { kind: "emotion"; name: string }
    /** A matched `@@inject` offers the current `text` to the caller for the message at `chatID`. */
    | { kind: "inject"; text: string };

export type RegexScriptRun = {
    mode: RegexScriptMode;
    /** The message index the text belongs to, or -1 (no `@@inject`, no `@@repeat_back`). */
    chatID: number;
    /** CBS for this run's chat, served by `server/src/prompt/scripts.ts`. */
    parse: (text: string) => string;
    /**
     * `@@repeat_back`: the text of the previous message with the role of the one at `chatID`, or
     * the chat's first message. A throwing source lookup stops the current script.
     */
    repeatBackSource: () => string;
    /**
     * Applies an effect where its script matched, inside the script's `try` (a throw skips the
     * rest of that script). The adapters in `server/src/prompt/scripts.ts` and
     * `server/src/prompt/transform.ts` decide which effects write or collect results.
     */
    applyEffect: (effect: RegexScriptEffect) => void;
};

const dreg = /{{data}}/g;

// Per worker. 512 entries keep recurring script sets warm and cap retention of CBS-expanded patterns.
const COMPILED_REGEX_CACHE_LIMIT = 512;
const compiledRegexCache = new Map<string, RegExp>();
// Track loans separately so LRU eviction cannot make an active key available for another loan.
const lentRegexKeys = new Set<string>();

function getCompiledRegex(key: string, input: string, flag: string): RegExp {
    const regex = compiledRegexCache.get(key) ?? new RegExp(input, flag);
    compiledRegexCache.delete(key);
    compiledRegexCache.set(key, regex);
    if (compiledRegexCache.size > COMPILED_REGEX_CACHE_LIMIT) {
        compiledRegexCache.delete(compiledRegexCache.keys().next().value!);
    }
    return regex;
}

type ParsedScript = {
    script: customscript;
    order: number;
    actions: string[];
};

/**
 * Splits a flag into its native flags and the actions of its `<...>` blocks. A block is never empty and ends at the
 * next `>` of its line.
 */
export function parseFlagActions(flag: string): { flag: string; actions: string[] } {
    const actions: string[] = [];
    let nativeFlags = "";
    for (const line of flag.split(/([\n\r\u2028\u2029])/)) {
        let from = 0;
        for (let open = line.indexOf("<"); open !== -1; open = line.indexOf("<", from)) {
            const close = line.indexOf(">", open + 2);
            // No later "<" of the line is closed either. A stranger's script can hold any number of them, and the
            // server reads flags outside the worker that has a time limit.
            if (close === -1) break;
            for (const action of line.slice(open + 1, close).split(",")) {
                actions.push(action.trim());
            }
            nativeFlags += line.slice(from, open);
            from = close + 1;
        }
        nativeFlags += line.slice(from);
    }
    return { flag: nativeFlags, actions };
}

function parseScripts(scripts: customscript[]): ParsedScript[] {
    const parsed: ParsedScript[] = [];
    let orderChanged = false;
    for (const script of scripts) {
        if (script.ableFlag && script.flag?.includes("<")) {
            const { flag, actions: tokens } = parseFlagActions(script.flag);
            let order = 0;
            const actions: string[] = [];
            for (const token of tokens) {
                if (token.startsWith("order ")) {
                    order = parseInt(token.substring(6));
                    orderChanged = true;
                } else {
                    actions.push(token);
                }
            }
            parsed.push({
                script: { ...script, flag },
                order,
                actions,
            });
            continue;
        }
        parsed.push({
            script,
            order: 0,
            actions: [],
        });
    }

    if (orderChanged) {
        parsed.sort((a, b) => b.order - a.order); //sort by order
    }
    return parsed;
}

/**
 * Runs scripts of `run.mode`. A throw stops that script there; earlier changes and effects stay,
 * including move rewrites made before `parse` throws. `<order n>` and `<...>` actions are read
 * only with `ableFlag` and a flag containing `<`. Input order is retained unless some script has
 * an order, when scripts sort by descending order.
 *
 * Native flags are sanitized to `dgimsuvy` and deduplicated, with `u` if none remain. An enabled
 * empty flag, including one emptied by action extraction, first falls back to legacy `g`.
 * Move actions remove the first `g` before sanitation; repeated `g`s can leave it enabled.
 *
 * Each worker keeps the 512 most recently used compiled expressions by final flag and pattern.
 * A script borrows its expression until all its work ends. Nested requests for a borrowed key
 * compile a fresh, uncached expression. Each use starts with `lastIndex` at zero.
 *
 * The plain replacement path (`replaceAndParse`) skips `parse` only when `replaced === data`
 * (including a match replaced with the same string) and `isCbsPlainText` in
 * `shared/cbs/evaluator.ts` finds no `{{`, `{#`, or case-insensitive `<user>`/`<char>`/`<bot>`.
 * Skipping that host parse also skips its CBS budget check. Changed plain replacements,
 * matched `@@inject` edits, matched move results (or unchanged move text containing CBS), and
 * changed `@@repeat_back` edits run bounded multi-pass CBS (`parseScriptCBS`). The check sees the
 * current text, including constructs introduced by an earlier script. Unmatched `@@`/action
 * branches other than `@@repeat_back` do not parse their result; `<cbs>` may already have
 * parsed its pattern before matching.
 */
export const MAX_SCRIPT_CBS_PASSES = 5;

/**
 * Evaluates CBS up to `MAX_SCRIPT_CBS_PASSES` times, stopping early on a fixed point or once
 * `isCbsPlainText` holds.
 */
export function parseScriptCBS(text: string, parse: (text: string) => string): string {
    let current = text;
    for (let pass = 0; pass < MAX_SCRIPT_CBS_PASSES; pass++) {
        const next = parse(current);
        if (next === current || isCbsPlainText(next)) {
            return next;
        }
        current = next;
    }
    return current;
}

export function runRegexScripts(data: string, scripts: customscript[], run: RegexScriptRun): string {
    const { mode, chatID, parse } = run;
    const replaceAndParse = (reg: RegExp, outScript: string) => {
        const replaced = data.replace(reg, outScript);
        return replaced === data && isCbsPlainText(replaced) ? replaced : parseScriptCBS(replaced, parse);
    };

    function executeScript(pscript: ParsedScript) {
        const script = pscript.script;

        if (script.in === "" || script.type !== mode) {
            return;
        }

        let outScript2 = script.out.replaceAll("$n", "\n");
        let outScript = outScript2.replace(dreg, "$&");
        let flag = "g";
        if (script.ableFlag) {
            flag = script.flag || "g";
        }
        if (
            outScript.startsWith("@@move_top") ||
            outScript.startsWith("@@move_bottom") ||
            pscript.actions.includes("move_top") ||
            pscript.actions.includes("move_bottom")
        ) {
            flag = flag.replace("g", ""); //temperary fix
        }
        if (outScript.endsWith(">") && !pscript.actions.includes("no_end_nl")) {
            outScript += "\n";
        }
        //remove unsupported flag
        flag = flag.trim().replace(/[^dgimsuvy]/g, "");

        //remove repeated flags
        flag = flag
            .split("")
            .filter((v, i, a) => a.indexOf(v) === i)
            .join("");

        if (flag.length === 0) {
            flag = "u";
        }

        let input = script.in;
        if (pscript.actions.includes("cbs")) {
            // `parse` may keep a comment for the stored text. In a pattern it would have to match.
            input = withoutHiddenCalls(parse(input));
        }

        const key = typeof input === "string" ? `${flag}:${input}` : undefined;
        const useCache = key !== undefined && !lentRegexKeys.has(key);
        if (useCache) {
            lentRegexKeys.add(key);
        }
        try {
            const reg = useCache ? getCompiledRegex(key, input, flag) : new RegExp(input, flag);
            reg.lastIndex = 0;
            if (outScript.startsWith("@@") || pscript.actions.length > 0) {
                if (reg.test(data)) {
                    if (outScript.startsWith("@@emo ")) {
                        run.applyEffect({ kind: "emotion", name: script.out.substring(6).trim() });
                    } else if (
                        (outScript.startsWith("@@inject") || pscript.actions.includes("inject")) &&
                        chatID !== -1
                    ) {
                        run.applyEffect({ kind: "inject", text: data });
                        const replaced = data.replace(reg, "");
                        if (replaced !== data) {
                            data = parseScriptCBS(replaced, parse);
                        }
                    } else if (
                        outScript.startsWith("@@move_top") ||
                        outScript.startsWith("@@move_bottom") ||
                        pscript.actions.includes("move_top") ||
                        pscript.actions.includes("move_bottom")
                    ) {
                        const beforeMove = data;
                        const isGlobal = flag.includes("g");
                        const matchAll = isGlobal ? data.matchAll(reg) : [data.match(reg)];
                        data = data.replace(reg, "");
                        for (const matched of matchAll) {
                            if (matched) {
                                const inData = matched[0];
                                let out = outScript
                                    .replace("@@move_top ", "")
                                    .replace("@@move_bottom ", "")
                                    .replace(/(?<!\$)\$[0-9]+/g, (v) => {
                                        const index = parseInt(v.substring(1));
                                        if (index < matched.length) {
                                            return matched[index];
                                        }
                                        return v;
                                    })
                                    .replace(/\$\&/g, inData)
                                    .replace(/(?<!\$)\$<([^>]+)>/g, (v) => {
                                        // The client indexes the groups by a number here.
                                        const groupName = parseInt(v.substring(2, v.length - 1)) as unknown as string;
                                        if (matched.groups && matched.groups[groupName]) {
                                            return matched.groups[groupName];
                                        }
                                        return v;
                                    });
                                if (outScript.startsWith("@@move_top") || pscript.actions.includes("move_top")) {
                                    data = out + "\n" + data;
                                } else {
                                    data = data + "\n" + out;
                                }
                            }
                        }
                        // The moved text goes through bounded multi-pass CBS like any other replacement.
                        if (data !== beforeMove || !isCbsPlainText(data)) {
                            data = parseScriptCBS(data, parse);
                        }
                    } else {
                        data = replaceAndParse(reg, outScript);
                    }
                } else {
                    if (
                        (outScript.startsWith("@@repeat_back") || pscript.actions.includes("repeat_back")) &&
                        chatID !== -1
                    ) {
                        const beforeRepeat = data;
                        const v = outScript.split(" ", 2)[1];
                        const lastChat = withoutHiddenCalls(run.repeatBackSource());

                        // `match` answers null when the previous message does not match; reading
                        // `r[0]` then throws and stops the script, as on the client.
                        const r = lastChat.match(reg)!;
                        if (!v) {
                            data = data + r[0];
                        } else if (r[0]) {
                            switch (v) {
                                case "end":
                                    data = data + r[0];
                                    break;
                                case "start":
                                    data = r[0] + data;
                                    break;
                                case "end_nl":
                                    data = data + "\n" + r[0];
                                    break;
                                case "start_nl":
                                    data = r[0] + "\n" + data;
                                    break;
                            }
                        }
                        if (data !== beforeRepeat) {
                            data = parseScriptCBS(data, parse);
                        }
                    }
                }
            } else {
                data = replaceAndParse(reg, outScript);
            }
        } finally {
            if (useCache) {
                lentRegexKeys.delete(key);
            }
        }
    }

    for (const script of parseScripts(scripts)) {
        try {
            executeScript(script);
        } catch (error) {
            console.error(error);
        }
    }
    return data;
}

/**
 * The tuple-framed cache key of a run: the text, mode, chat (`chatKey`), message index, and every script of the mode
 * (an enabled `cbs` action expands the input through `parse` for the same chat the scripts run for).
 * A literally empty source is skipped by execution, unlike a CBS source that expands to an empty regex.
 * `onPattern` shares each effective pattern in declaration order with callers building another key.
 */
export function regexScriptCacheKey(
    scripts: customscript[],
    data: string,
    mode: RegexScriptMode,
    chatID: number,
    chatKey: string,
    parse: (text: string) => string,
    onPattern?: (pattern: string) => void,
): string {
    const entries: [string, string, string, number, boolean][] = [];
    for (const script of scripts) {
        if (script.type !== mode) {
            continue;
        }
        const expandPattern =
            script.ableFlag && script.flag?.includes("<") && parseFlagActions(script.flag).actions.includes("cbs");
        const pattern = expandPattern ? parse(script.in) : script.in;
        onPattern?.(pattern);
        entries.push([pattern, script.out, script.flag ?? "", script.ableFlag ? 1 : 0, script.in === ""]);
    }
    return JSON.stringify([data, mode, chatKey, chatID, entries]);
}

/** A run's final output by its key: the most recent 1,000. */
export function createScriptCache(limit = 1000) {
    const entries = new Map<string, string>();
    return {
        get: (key: string) => entries.get(key),
        set: (key: string, value: string) => {
            entries.set(key, value);
            if (entries.size > limit) {
                entries.delete(entries.keys().next().value!);
            }
        },
    };
}
