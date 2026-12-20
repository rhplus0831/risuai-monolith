import { REDACTED, SECRET_HEADERS, redactUrlCredentials } from "../../../shared/logRedaction.ts";

// The entry module can print a chunk failure before boot. Keep this formatter independent of the
// recorder and its storage, and look up the live console so the opt-in wrappers see each line.
let printing = false;
function output(level: "log" | "warn" | "error" | "info") {
    return (...args: unknown[]): void => {
        if (printing) return;
        printing = true;
        try {
            console[level](logText(args));
        } catch {
            // A value with a throwing getter or a broken console must not disrupt the caller.
        } finally {
            printing = false;
        }
    };
}

export const productionLog = output("log");
export const productionWarn = output("warn");
export const productionError = output("error");
export const productionInfo = output("info");

export function logText(args: readonly unknown[]): string {
    return cut(maskSecrets(formatArgs(args)));
}

/** An entry's text is cut to this many characters (after masking). */
export const MAX_TEXT_CHARS = 4000;

/** How deep, how many items, and how long a nested string `describe` writes. */
const DESCRIBE_DEPTH = 3;
const DESCRIBE_ITEMS = 20;
const DESCRIBE_NESTED_STRING = 200;

function cut(text: string): string {
    if (text.length <= MAX_TEXT_CHARS) {
        return text;
    }
    return `${text.slice(0, MAX_TEXT_CHARS)}… (+${text.length - MAX_TEXT_CHARS} chars)`;
}

const SECRET_PATTERNS: readonly [RegExp, string][] = [
    [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, `$1 ${REDACTED}`],
    [/\bsk-[A-Za-z0-9_-]{16,}/g, REDACTED],
    [/\bAIza[0-9A-Za-z_-]{30,}/g, REDACTED],
    [
        /([?&](?:key|api[_-]?key|x-api-key|x-goog-api-key|risu-auth|ticket|token|access_token|auth_token)=)[^&\s"'#]+/gi,
        `$1${REDACTED}`,
    ],
    [
        /("(?:api[_-]?key|x-api-key|x-goog-api-key|risu-auth|ticket|authorization|access_token|refresh_token|id_token|client_secret|password|secret|token)"\s*:\s*")(?:[^"\\]|\\.)*"/gi,
        `$1${REDACTED}"`,
    ],
];

function isSecretKey(key: string): boolean {
    return (
        SECRET_HEADERS.has(key.toLowerCase()) ||
        /^(?:api_?key|(?:access_|refresh_|id_)?token|client_secret|password|secret|ticket)$/i.test(key)
    );
}

/** Masks bearer/basic credentials, common API key shapes, key query parameters, and named JSON secrets. */
export function maskSecrets(text: string): string {
    let out = redactUrlCredentials(text);
    for (const [pattern, replacement] of SECRET_PATTERNS) {
        out = out.replace(pattern, replacement);
    }
    return out;
}

/** The console's rendering of a call's arguments, as text: `%s %d %i %f %o %O %c` in a leading string, then the rest. */
export function formatArgs(args: readonly unknown[]): string {
    const rest = [...args];
    const parts: string[] = [];
    const budget = { left: MAX_TEXT_CHARS * 2 };
    if (typeof rest[0] === "string" && rest[0].includes("%")) {
        const format = rest.shift() as string;
        parts.push(
            format.replace(/%([sdifoOc%])/g, (match, spec: string) => {
                if (spec === "%") {
                    return "%";
                }
                if (rest.length === 0) {
                    return match;
                }
                const value = rest.shift();
                switch (spec) {
                    case "c":
                        return "";
                    case "d":
                    case "i":
                        return typeof value === "symbol" ? "NaN" : String(Number.parseInt(String(value), 10));
                    case "f":
                        return typeof value === "symbol" ? "NaN" : String(Number(value));
                    case "s":
                        return typeof value === "string" ? value : describe(value, 0, new WeakSet(), budget);
                    default:
                        return describe(value, 0, new WeakSet(), budget);
                }
            }),
        );
    }
    for (const value of rest) {
        parts.push(describe(value, 0, new WeakSet(), budget));
    }
    return parts.join(" ");
}

function describe(value: unknown, depth: number, seen: WeakSet<object>, budget: { left: number }): string {
    if (budget.left <= 0) {
        return "…";
    }
    const out = describeValue(value, depth, seen, budget);
    budget.left -= out.length;
    return out;
}

function describeValue(value: unknown, depth: number, seen: WeakSet<object>, budget: { left: number }): string {
    switch (typeof value) {
        case "string":
            if (depth === 0) {
                return value;
            }
            return JSON.stringify(
                value.length > DESCRIBE_NESTED_STRING ? `${value.slice(0, DESCRIBE_NESTED_STRING)}…` : value,
            );
        case "bigint":
            return `${value}n`;
        case "symbol":
            return value.toString();
        case "function":
            return `[Function ${value.name || "anonymous"}]`;
        case "object":
            break;
        default:
            return String(value);
    }
    if (value === null) {
        return "null";
    }
    if (value instanceof Error) {
        const head = `${value.name}: ${value.message}`;
        const stack = typeof value.stack === "string" ? value.stack : "";
        return stack.includes(value.message) ? stack : stack ? `${head}\n${stack}` : head;
    }
    if (typeof Node !== "undefined" && value instanceof Node) {
        return `<${value.nodeName.toLowerCase()}>`;
    }
    const binary = describeBinary(value);
    if (binary !== null) {
        return binary;
    }
    if (seen.has(value)) {
        return "[Circular]";
    }
    if (depth >= DESCRIBE_DEPTH) {
        return Array.isArray(value) ? `[Array(${value.length})]` : "[Object]";
    }
    seen.add(value);
    try {
        const items: string[] = [];
        const more = (total: number) => (total > DESCRIBE_ITEMS ? [`… ${total - DESCRIBE_ITEMS} more`] : []);
        if (Array.isArray(value)) {
            for (const item of value.slice(0, DESCRIBE_ITEMS)) {
                items.push(describe(item, depth + 1, seen, budget));
            }
            return `[${[...items, ...more(value.length)].join(", ")}]`;
        }
        if (value instanceof Map) {
            for (const [key, item] of value) {
                if (items.length >= DESCRIBE_ITEMS) {
                    break;
                }
                const name = describe(key, depth + 1, seen, budget);
                const secret = typeof key === "string" && isSecretKey(key);
                items.push(`${name} => ${secret ? REDACTED : describe(item, depth + 1, seen, budget)}`);
            }
            return `Map(${value.size}) {${[...items, ...more(value.size)].join(", ")}}`;
        }
        if (value instanceof Set) {
            for (const item of value) {
                if (items.length >= DESCRIBE_ITEMS) {
                    break;
                }
                items.push(describe(item, depth + 1, seen, budget));
            }
            return `Set(${value.size}) {${[...items, ...more(value.size)].join(", ")}}`;
        }
        const keys = Object.keys(value);
        for (const key of keys.slice(0, DESCRIBE_ITEMS)) {
            // Object keys are printed without JSON quotes, so mask sensitive fields before reading.
            if (isSecretKey(key)) {
                items.push(`${key}: ${REDACTED}`);
                continue;
            }
            let item: string;
            try {
                item = describe((value as Record<string, unknown>)[key], depth + 1, seen, budget);
            } catch {
                item = "[unreadable]";
            }
            items.push(`${key}: ${item}`);
        }
        const name = Object.getPrototypeOf(value)?.constructor?.name;
        const prefix = typeof name === "string" && name !== "Object" && name !== "" ? `${name} ` : "";
        return `${prefix}{${[...items, ...more(keys.length)].join(", ")}}`;
    } finally {
        seen.delete(value);
    }
}

/** How many leading items of a typed array `describeBinary` shows. */
const BINARY_SAMPLE = 8;

/**
 * A typed array, `DataView`, `ArrayBuffer`, or `Blob` as its type and size (a typed array with its first
 * few items), without walking its contents; null for anything else. Works across realms.
 */
function describeBinary(value: object): string | null {
    const tag = Object.prototype.toString.call(value).slice(8, -1);
    if (tag === "ArrayBuffer" || tag === "SharedArrayBuffer") {
        return `${tag}(${(value as ArrayBuffer).byteLength})`;
    }
    if (ArrayBuffer.isView(value)) {
        if (tag === "DataView") {
            return `DataView(${value.byteLength})`;
        }
        const view = value as unknown as ArrayLike<number | bigint>;
        const sample = Array.prototype.slice.call(view, 0, BINARY_SAMPLE).map(String);
        const rest = view.length > BINARY_SAMPLE ? [`… ${view.length - BINARY_SAMPLE} more`] : [];
        return `${tag}(${view.length}) [${[...sample, ...rest].join(", ")}]`;
    }
    if (typeof Blob !== "undefined" && value instanceof Blob) {
        const file = typeof File !== "undefined" && value instanceof File;
        const name = file ? `File ${JSON.stringify(value.name)}` : "Blob";
        return `${name}(${value.size}${value.type ? `, ${value.type}` : ""})`;
    }
    return null;
}
