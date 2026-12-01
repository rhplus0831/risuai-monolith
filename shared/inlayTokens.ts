/**
 * Replace nonempty inlay/inlayed/inlayeddata tokens with literal text, without crossing a line break.
 * Each search starts after the last token. If a line has no closing delimiter, none of its later openers can
 * close either, so stop scanning that line instead of repeatedly searching the same suffix.
 */
export function replaceInlayTokens(text: string, replacement: string): string {
    return text.replace(/[^\r\n\u2028\u2029]+/g, (line) => {
        const opener = /{{(?:inlay|inlayed|inlayeddata)::/g;
        const parts: string[] = [];
        let copied = 0;
        for (let match = opener.exec(line); match; match = opener.exec(line)) {
            // A payload needs one character; a third closing brace can close a payload consisting of `}`.
            const end = line.indexOf("}}", opener.lastIndex + 1);
            if (end === -1) break;
            parts.push(line.slice(copied, match.index), replacement);
            copied = opener.lastIndex = end + 2;
        }
        parts.push(line.slice(copied));
        return parts.join("");
    });
}
