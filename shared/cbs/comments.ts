/**
 * Lowercase text for plain lore keys and memory page names. Skip complete CBS comments
 * without evaluating their nested calls. An unfinished comment stays searchable.
 */
export function plainMatchText(text: string): string {
    const lower = text.toLocaleLowerCase();
    if (!lower.includes("{{")) return lower;

    const parts: string[] = [];
    // An ordinary call saves zero. A comment saves the number of pieces to keep if it
    // closes, so an inner comment can close even when its outer comment never does.
    const stack: number[] = [];
    let from = 0;
    for (const token of lower.matchAll(/\{\{(\/\/|[a-z\s_-]+:)?|\}\}/g)) {
        if (token[0] === "}}") {
            const keep = stack.pop();
            if (keep) {
                parts.length = keep;
                from = token.index + 2;
            }
        } else if (token[1] === "//" || token[1]?.replace(/[\s_-]/g, "") === "comment:") {
            // The CBS evaluator ignores whitespace, hyphens and underscores in function names.
            parts.push(lower.slice(from, token.index));
            from = token.index;
            stack.push(parts.length);
        } else {
            stack.push(0);
        }
    }
    parts.push(lower.slice(from));
    return parts.join("");
}
