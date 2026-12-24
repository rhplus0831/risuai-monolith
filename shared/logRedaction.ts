/** Replacement text for a masked credential or named secret field. */
export const REDACTED = "[redacted]";

/** Header names shared by server history and the tab's request log. */
export const SECRET_HEADERS: ReadonlySet<string> = new Set([
    "authorization",
    "proxy-authorization",
    "x-api-key",
    "x-goog-api-key",
    "api-key",
    "apikey",
    "xi-api-key",
    "risu-auth",
    "mcp-session-id",
    "cookie",
    "set-cookie",
]);

/** Lowercase credential query names shared by URL masking and embedding cache identity. */
export const SECRET_QUERY_FIELDS: ReadonlySet<string> = new Set([
    "key",
    "api_key",
    "api-key",
    "apikey",
    "x-api-key",
    "x-goog-api-key",
    "risu-auth",
    "ticket",
    "token",
    "access_token",
    "auth",
    "auth_token",
    "secret",
    "password",
    "passwd",
    "pwd",
    "sig",
    "signature",
    "credential",
    "session_id",
    "session",
]);
/** Masked in logs too. Not in `SECRET_QUERY_FIELDS`: a longer list there makes stored vectors be computed again. */
const SECRET_QUERY_NAME = /key|token|secret|auth|session|password|sig/i;
const URL_USERINFO = /((?:\b[a-z][a-z\d+.-]*:|^)\/\/)[^/?#\s"'\\<>]+@/gi;
const QUERY_FIELD = /[?&]([^?&#=\s"'\\<>]+)=/g;
const QUERY_VALUE = /[^&#\s"'\\<>]*/y;

/** Removes URL userinfo and masks credential query values, including in URLs embedded in log text. */
export function redactUrlCredentials(value: string): string {
    const text = value.replace(URL_USERINFO, "$1");
    let output = "";
    let start = 0;
    for (const match of text.matchAll(QUERY_FIELD)) {
        if (match.index < start) {
            continue;
        }
        const name = match[1];
        const decodedName = name.includes("%") ? (new URLSearchParams(`name=${name}`).get("name") ?? name) : name;
        if (SECRET_QUERY_FIELDS.has(decodedName.toLowerCase()) || SECRET_QUERY_NAME.test(decodedName)) {
            const valueStart = match.index + match[0].length;
            QUERY_VALUE.lastIndex = valueStart;
            QUERY_VALUE.exec(text);
            output += text.slice(start, valueStart) + REDACTED;
            start = QUERY_VALUE.lastIndex;
        }
    }
    return output + text.slice(start);
}

/**
 * An address for a file that leaves the app: without user name, password, query and fragment, because
 * a key can have any name there. Text without these parts stays as it is.
 */
export function shortenAddress(address: string): string {
    const bare = address.replace(/[?#].*$/s, "");
    try {
        const url = new URL(bare);
        if (url.username === "" && url.password === "") return bare;
        url.username = "";
        url.password = "";
        return url.href;
    } catch {
        return bare.replace(URL_USERINFO, "$1");
    }
}

/**
 * `shortenAddress` for a module's MCP identifier. Only the origin of a server stays, since its path
 * often holds the key; `internal:` and `plugin:` name a tool of the app or a plugin.
 */
export function shortenMcpAddress(identifier: string): string {
    if (identifier.startsWith("internal:") || identifier.startsWith("plugin:")) return identifier;
    try {
        if (identifier.startsWith("stdio:")) {
            const { url } = JSON.parse(identifier.slice("stdio:".length));
            return `stdio:${JSON.stringify(typeof url === "string" ? { url: shortenMcpAddress(url) } : {})}`;
        }
        const { origin, href } = new URL(identifier);
        if (href === `${origin}/`) return identifier;
        if (origin !== "null") return origin;
    } catch {
        // Not an address: no server is reached through it.
    }
    return "";
}

/** Header rows in settings can hold credentials under any header name. */
export function isAdditionalHeaderParam(entry: unknown): boolean {
    return Array.isArray(entry) && typeof entry[0] === "string" && entry[0].toLowerCase().startsWith("header::");
}

/** Masks named credentials in the JSON text of a log entry's request headers. */
export function redactHeaderText(header: string): string {
    try {
        const parsed = JSON.parse(header);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            return header;
        }
        let changed = false;
        for (const name of Object.keys(parsed)) {
            if (SECRET_HEADERS.has(name.toLowerCase()) && typeof parsed[name] === "string" && parsed[name] !== "") {
                parsed[name] = REDACTED;
                changed = true;
            }
        }
        return changed ? JSON.stringify(parsed, null, 2) : header;
    } catch {
        return header;
    }
}

const SECRET_BODY_FIELDS = new Set([
    "access_token",
    "refresh_token",
    "client_secret",
    "id_token",
    "code_verifier",
    "token",
]);

function redactFormText(body: string): string {
    if (!body.includes("=")) {
        return body;
    }
    let isCodeGrant: boolean | undefined;
    return body.replace(/(^|&)([^=&]+)=([^&]*)/g, (field, prefix: string, name: string) => {
        try {
            const decodedName = decodeURIComponent(name.replace(/\+/g, " ")).toLowerCase();
            if (
                SECRET_BODY_FIELDS.has(decodedName) ||
                (decodedName === "code" &&
                    (isCodeGrant ??= new URLSearchParams(body).get("grant_type") === "authorization_code"))
            ) {
                return `${prefix}${name}=${encodeURIComponent(REDACTED)}`;
            }
        } catch {
            // Malformed form names are not OAuth field names.
        }
        return field;
    });
}

/** Other text is not parsed: throwing and catching a `SyntaxError` for each plain string is slow. */
const PARSEABLE_JSON_START = /^\s*[{["]/;

/** Masks OAuth credentials in serialized JSON or form bodies, preserving other log text. */
export function redactBodyText(body: string): string {
    if (typeof body !== "string" || body === "") {
        return body;
    }
    if (!PARSEABLE_JSON_START.test(body)) {
        return redactFormText(body);
    }
    try {
        let changed = false;
        const parsed = JSON.parse(body, function (key, value) {
            if (
                SECRET_BODY_FIELDS.has(key.toLowerCase()) ||
                (key.toLowerCase() === "code" && this?.grant_type === "authorization_code")
            ) {
                changed = true;
                return value === "" || value === null ? value : REDACTED;
            }
            if (typeof value === "string") {
                const redacted = redactBodyText(value);
                changed ||= redacted !== value;
                return redacted;
            }
            return value;
        });
        return changed ? JSON.stringify(parsed, null, 2) : body;
    } catch {
        return redactFormText(body);
    }
}
