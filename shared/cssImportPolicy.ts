/** Policy for message CSS imports. No browser or persistence dependencies. */
export const MAX_ALLOWED_CSS_IMPORT_HOSTS = 100;

export const FONT_HOSTS: ReadonlySet<string> = new Set([
    "fonts.googleapis.com",
    "fonts.gstatic.com",
    "fonts.bunny.net",
    "use.typekit.net",
    "hangeul.pstatic.net",
    "fonts.cdnfonts.com",
]);
const FONT_PATHS: Readonly<Record<string, readonly string[]>> = {
    "cdn.jsdelivr.net": [
        "/gh/projectnoonnu/",
        "/gh/orioncactus/pretendard",
        "/npm/pretendard",
        "/gh/sun-typeface/",
        "/gh/wanteddev/wanted-sans",
    ],
    "fastly.jsdelivr.net": ["/gh/projectnoonnu/", "/gh/orioncactus/pretendard"],
};
const whitespace = /[\t\n\f\r ]/;

/** A CSS escape consumes up to six hex digits and one optional CSS whitespace character. */
function escapeAt(text: string, start: number): { value: string; end: number } | null {
    let end = start + 1;
    if (end >= text.length) return null;
    if (/[\n\r\f]/.test(text[end])) return null;
    const hex = /^[\da-f]{1,6}/i.exec(text.slice(end));
    if (!hex) return { value: text[end], end: end + 1 };
    end += hex[0].length;
    if (text[end] === "\r" && text[end + 1] === "\n") end += 2;
    else if (end < text.length && whitespace.test(text[end])) end++;
    const code = Number.parseInt(hex[0], 16);
    if (!code || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return null;
    return { value: String.fromCodePoint(code), end };
}

/** Reads the first string/URL token; media, layer and supports clauses follow that token. */
export function extractCssImportUrl(rawImport: string): string | null {
    const text = rawImport.trim();
    const wrapper = /^url\s*\(\s*/i.exec(text);
    let at = wrapper?.[0].length ?? 0;
    const quote = text[at] === '"' || text[at] === "'" ? text[at++] : null;
    if (!wrapper && !quote) return null;
    let value = "";
    let closed = false;
    while (at < text.length) {
        const char = text[at];
        if (quote ? char === quote : char === ")" || whitespace.test(char)) {
            if (quote) at++;
            closed = true;
            break;
        }
        if (char === "\\") {
            // CSS string line continuations are valid; unquoted URL continuations are not.
            if (quote && /[\n\r\f]/.test(text[at + 1] ?? "")) {
                at += text[at + 1] === "\r" && text[at + 2] === "\n" ? 3 : 2;
                continue;
            }
            const escaped = escapeAt(text, at);
            if (!escaped) return null;
            value += escaped.value;
            at = escaped.end;
        } else {
            if (/[\x00-\x1f\x7f]/.test(char) || (!quote && /["'(]/.test(char))) return null;
            value += char;
            at++;
        }
    }
    if (!closed || !value) return null;
    if (wrapper) {
        while (at < text.length && whitespace.test(text[at])) at++;
        if (text[at++] !== ")") return null;
    }
    // A second token must be separated, and cannot introduce another CSS statement/block.
    if (at < text.length && !whitespace.test(text[at])) return null;
    if (/[;{}]/.test(text.slice(at))) return null;
    return value;
}

/** Settings accept a domain or an HTTPS URL; grants always cover an exact DNS hostname. */
export function normalizeCssImportHost(input: string): string | null {
    const candidate = input.trim();
    if (!candidate || /[\s\x00-\x1f\x7f\\]/.test(candidate)) return null;
    const fullUrl = /^https:\/\//i.test(candidate);
    if (!fullUrl && /[/:?#@]/.test(candidate)) return null;
    try {
        const url = new URL(fullUrl ? candidate : `https://${candidate}`);
        const authority = (fullUrl ? candidate.slice(8) : candidate).split(/[/?#]/)[0];
        if (url.protocol !== "https:" || url.username || url.password || /[:%@]/.test(authority)) return null;
        const host = url.hostname.replace(/\.$/, "");
        if (host.length > 253 || !host.includes(".") || host.endsWith(".localhost")) return null;
        if (/^[\d.]+$/.test(host)) return null;
        if (!host.split(".").every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return null;
        return host;
    } catch {
        return null;
    }
}

export function normalizeAllowedCssImportHosts(raw: unknown): string[] {
    const hosts = new Set<string>();
    if (!Array.isArray(raw)) return [];
    for (const input of raw) {
        const host = typeof input === "string" ? normalizeCssImportHost(input) : null;
        if (host) hosts.add(host);
        if (hosts.size === MAX_ALLOWED_CSS_IMPORT_HOSTS) break;
    }
    return [...hosts];
}

export type CssImportClassification =
    | { outcome: "allow"; url: string; host: string; source: "builtin" | "user" }
    | { outcome: "prompt"; url: string; host: string }
    | { outcome: "deny" };

export function classifyCssImport(rawImport: string, userAllowedHosts: readonly string[]): CssImportClassification {
    const rawUrl = extractCssImportUrl(rawImport)?.trim();
    if (!rawUrl || !/^https:\/\//i.test(rawUrl) || /[\s\x00-\x1f\x7f\\]/.test(rawUrl)) return { outcome: "deny" };
    try {
        const url = new URL(rawUrl);
        const host = normalizeCssImportHost(url.hostname);
        if (!host || url.protocol !== "https:" || url.username || url.password) return { outcome: "deny" };
        // URL resolves dot segments before any prefix check. Reject traversal attempts altogether,
        // including encoded dots, rather than offering a grant for an escaped CDN repository.
        const path = /^https:\/\/[^/?#]*(\/[^?#]*)?/i.exec(rawUrl)?.[1] ?? "";
        if (
            path
                .replace(/%2f|%5c/gi, "/")
                .split("/")
                .some((part) => part.replace(/%2e/gi, ".") === "..")
        )
            return { outcome: "deny" };
        // Shared CDN routes must be unambiguous even if a server decodes a path again.
        const builtin =
            !url.port &&
            (FONT_HOSTS.has(host) ||
                (!/%(?:25|2f|5c)/i.test(url.pathname) &&
                    FONT_PATHS[host]?.some((prefix) => {
                        if (!url.pathname.startsWith(prefix)) return false;
                        return (
                            prefix.endsWith("/") ||
                            ["", "/", "@"].includes(url.pathname.slice(prefix.length, prefix.length + 1))
                        );
                    })));
        if (builtin) return { outcome: "allow", url: url.href, host, source: "builtin" };
        if (userAllowedHosts.includes(host)) return { outcome: "allow", url: url.href, host, source: "user" };
        return { outcome: "prompt", url: url.href, host };
    } catch {
        return { outcome: "deny" };
    }
}
