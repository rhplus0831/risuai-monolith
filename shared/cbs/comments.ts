/** `text` without its complete calls of `names`, whatever they nest. An unfinished one stays. */
function withoutCalls(text: string, names: readonly string[]): string {
    if (!text.includes("{{")) return text;

    const parts: string[] = [];
    // An ordinary call saves zero. A dropped one saves the number of pieces to keep if it
    // closes, so an inner one can close even when its outer one never does.
    const stack: number[] = [];
    let from = 0;
    for (const token of text.matchAll(/\{\{(\/\/|[a-z\s_-]+:)?|\}\}/gi)) {
        if (token[0] === "}}") {
            const keep = stack.pop();
            if (keep) {
                parts.length = keep;
                from = token.index + 2;
            }
        } else if (token[1] && names.includes(token[1].toLowerCase().replace(/[\s_-]/g, ""))) {
            // The CBS evaluator ignores case, whitespace, hyphens and underscores in function names.
            parts.push(text.slice(from, token.index));
            from = token.index;
            stack.push(parts.length);
        } else {
            stack.push(0);
        }
    }
    parts.push(text.slice(from));
    return parts.join("");
}

/**
 * Lowercase text for plain lore keys and memory page names. Skip complete CBS comments
 * without evaluating their nested calls. An unfinished comment stays searchable.
 */
export function plainMatchText(text: string): string {
    return withoutCalls(text.toLocaleLowerCase(), ["//", "comment:"]);
}

/**
 * A stored message for a reader that does not evaluate it. The message keeps its `{{comment::...}}` and
 * `{{hidden_key::...}}` calls (`CbsParseArg.forStorage`); a model, a voice or a translator gets neither.
 */
export function withoutHiddenCalls(text: string): string {
    return withoutCalls(text, ["comment:", "hiddenkey:"]);
}
