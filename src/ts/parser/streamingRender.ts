/** Conservative block boundaries: prose and closed fences, with no cross-block syntax.
 * References, HTML, CBS, structural Markdown, math and escapes take the canonical full path.
 * Inline emphasis and code spans stay within their blank-line-delimited paragraphs.
 * A caller must also rule out whole-message display scripts and invalidate on display inputs.
 */
export function stableStreamingPrefix(text: string): number | null {
    if (/[<>{}\\\[\]$\uE000-\uF8FF]/u.test(text)) return null;
    let stable = 0;
    let offset = 0;
    let fence: string | null = null;
    for (const line of text.split(/(?<=\n)/)) {
        const body = line.replace(/\r?\n$/, "");
        const mark = /^( {0,3})(`{3,}|~{3,})/.exec(body);
        if (fence) {
            if (new RegExp(`^ {0,3}${fence[0]}{${fence.length},}\\s*$`).test(body)) fence = null;
        } else if (mark) {
            fence = mark[2];
        } else {
            if (/^(?: {4}|\t)/.test(body) || /^\s*(?:[-+*#>|]|\d+[.)])\s|^\s*(?:=+|-+)\s*$/.test(body)) return null;
            if (!body.trim() && line.endsWith("\n")) stable = offset + line.length;
        }
        offset += line.length;
    }
    return stable;
}

/** One row owns this cache. In-flight renders commit only under their original cancellation fence. */
export class StreamingRenderCache {
    private previous = "";
    private prefix = "";
    private html = "";
    private context: unknown;
    reset() {
        this.previous = "";
        this.prefix = "";
        this.html = "";
        this.context = undefined;
    }
    async render(
        text: string,
        context: unknown,
        parse: (text: string) => Promise<string>,
        signal?: AbortSignal,
    ): Promise<string | null> {
        const boundary = stableStreamingPrefix(text);
        if (boundary === null) {
            this.reset();
            return null;
        }
        if (this.context !== context || !text.startsWith(this.previous)) this.reset();
        const prefix = text.slice(0, boundary);
        const added = prefix.slice(this.prefix.length);
        const prefixHtml = this.html + (added ? await parse(added) : "");
        const tail = text.slice(boundary);
        const tailHtml = tail ? await parse(tail) : "";
        signal?.throwIfAborted();
        this.context = context;
        this.previous = text;
        this.prefix = prefix;
        this.html = prefixHtml;
        return prefixHtml + tailHtml;
    }
}

/** Same append-only rule for the synchronous CBS pre-pass, before Markdown sees the row. */
export class StreamingPrePass {
    private previous = "";
    private prefix = "";
    private parsed = "";
    private context: unknown;
    render(text: string, parse: (text: string) => string, enabled: boolean, context?: unknown): string {
        const boundary = enabled ? stableStreamingPrefix(text) : null;
        if (this.context !== context || boundary === null || !text.startsWith(this.previous)) {
            this.prefix = "";
            this.parsed = "";
        }
        this.context = context;
        this.previous = text;
        if (boundary === null) return parse(text);
        const prefix = text.slice(0, boundary);
        this.parsed += parse(prefix.slice(this.prefix.length));
        this.prefix = prefix;
        return this.parsed + parse(text.slice(boundary));
    }
}
