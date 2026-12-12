import path from "node:path";

/**
 * Folders under `save/` that hold user files. A logical key `<namespace>/<name>` is stored at
 * `save/<namespace>/<encodeFileName(name)>`; keys in any other namespace have no storage location.
 * Only `assets` remains: the database lives in the resource store (`save/data/`), and the
 * `save/database` and `save/remotes` folders of older versions are no longer read.
 */
export const STORAGE_NAMESPACES = ["assets"] as const;

const MAX_FILE_NAME_BYTES = 255;
/** Prefix of the hex fallback file name. A literal `~` in a readable name is always `%7E`. */
const HEX_FALLBACK_PREFIX = "~";
const hexHeaderRegex = /^(?:[0-9a-fA-F]{2})+$/;
const readableByteRegex = /^[a-z0-9._-]$/;
const windowsReservedStem = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;

/** Decodes bytes as UTF-8, or null when they are not valid UTF-8 (no replacement characters). */
function decodeUtf8Strict(bytes: Buffer): string | null {
    const text = bytes.toString("utf-8");
    return Buffer.from(text, "utf-8").equals(bytes) ? text : null;
}

/**
 * Decodes a `file-path` header segment (the hex UTF-8 bytes of a logical key). Returns null when the
 * segment is not well-formed hex or not valid UTF-8.
 */
export function decodeKeyHeader(header: string): string | null {
    if (!hexHeaderRegex.test(header)) {
        return null;
    }
    return decodeUtf8Strict(Buffer.from(header, "hex"));
}

function percentEncodeByte(byte: number): string {
    return "%" + byte.toString(16).toUpperCase().padStart(2, "0");
}

/**
 * Maps a logical name to one path component, reversibly and without collisions on case-insensitive
 * filesystems. Lowercase ASCII letters, digits, `.`, `_` and `-` stay readable. Every other UTF-8 byte,
 * including uppercase letters, `/`, `\` and `%`, becomes `%XX`. A trailing dot and the first character
 * of a Windows device name (`con.png`) are escaped too, so `.` and `..` can never be produced. When
 * the readable form is longer than 255 bytes, the name is stored as `~` plus its lowercase hex bytes.
 * Returns null for an empty name or one that fits neither form.
 */
export function encodeFileName(name: string): string | null {
    // UTF-8 needs at least one byte per code unit, before either filename encoding.
    if (name === "" || name.length > MAX_FILE_NAME_BYTES) {
        return null;
    }
    const bytes = Buffer.from(name, "utf-8");
    let readable = "";
    for (const byte of bytes) {
        const char = String.fromCharCode(byte);
        readable += readableByteRegex.test(char) ? char : percentEncodeByte(byte);
    }
    if (readable.endsWith(".")) {
        readable = readable.slice(0, -1) + percentEncodeByte(0x2e);
    }
    if (windowsReservedStem.test(readable.split(".")[0])) {
        readable = percentEncodeByte(readable.charCodeAt(0)) + readable.slice(1);
    }
    if (readable.length <= MAX_FILE_NAME_BYTES) {
        return readable;
    }
    const fallback = HEX_FALLBACK_PREFIX + bytes.toString("hex");
    return fallback.length <= MAX_FILE_NAME_BYTES ? fallback : null;
}

/** Inverse of `encodeFileName`. Returns null for any file name that `encodeFileName` would not produce. */
export function decodeFileName(fileName: string): string | null {
    let name: string | null;
    if (fileName.startsWith(HEX_FALLBACK_PREFIX)) {
        const hex = fileName.slice(HEX_FALLBACK_PREFIX.length);
        name = hexHeaderRegex.test(hex) ? decodeUtf8Strict(Buffer.from(hex, "hex")) : null;
    } else {
        try {
            name = decodeURIComponent(fileName);
        } catch {
            name = null;
        }
    }
    return name !== null && encodeFileName(name) === fileName ? name : null;
}

/** Splits a logical key into its namespace and the file name, or null when it has no storage location. */
function splitStorageKey(key: string): { namespace: string; fileName: string } | null {
    const slash = key.indexOf("/");
    if (slash <= 0) {
        return null;
    }
    const namespace = key.slice(0, slash);
    if (!(STORAGE_NAMESPACES as readonly string[]).includes(namespace)) {
        return null;
    }
    const fileName = encodeFileName(key.slice(slash + 1));
    return fileName === null ? null : { namespace, fileName };
}

/** Whether `key` is a logical key of the `assets` namespace that the storage routes can resolve. */
export function isAssetStorageKey(key: unknown): key is string {
    return typeof key === "string" && splitStorageKey(key)?.namespace === "assets";
}

/** The file for a logical key, or null when the key has no storage location. */
export function resolveStorageKey(savePath: string, key: string): string | null {
    const parts = splitStorageKey(key);
    if (parts === null) {
        return null;
    }
    const namespaceDir = path.resolve(savePath, parts.namespace);
    const fullPath = path.resolve(namespaceDir, parts.fileName);
    return path.dirname(fullPath) === namespaceDir ? fullPath : null;
}
