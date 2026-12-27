import { revokePermissionGrants } from "./permissionStore";

export const pluginPermissions = [
    "fetchLogs",
    "db",
    "dbWrite",
    "mainDom",
    "replacer",
    "provider",
    "sendChat",
    "inlay",
    "globalStyle",
    "embedding",
] as const;

export const permissionTimeKeys = (name: string) =>
    pluginPermissions.map((permission) => `${name}_${permission}_lastGrantTime`);

/**
 * A text that a plugin chose, such as its name, for a question that shows it in quotes. It may not look like the rest
 * of the question, push it out of sight, end the quotes, or turn the direction in which it is read.
 */
export const textInQuestion = (text: string, length = 100) =>
    String(text)
        .replace(/[\s\p{Bidi_Control}]+/gu, " ")
        .replace(/\p{Quotation_Mark}+/gu, "'")
        .slice(0, length);

type PluginNames = { name: string; displayName?: string };

/**
 * A plugin's name for a question: the one that the list of plugins shows. Where another of the `installed` plugins has
 * a name like it, the internal name follows. A plugin chooses both, but no two plugins have the same internal name.
 */
export function pluginInQuestion({ name, displayName }: PluginNames, installed: readonly PluginNames[] = []): string {
    const shown = textInQuestion(displayName || name);
    const internal = textInQuestion(name);
    const letters = (text: string) =>
        String(text)
            .normalize("NFKC")
            .replace(/[^\p{L}\p{N}]/gu, "")
            .toLowerCase();
    const isLike = (other: PluginNames) =>
        other.name !== name && [other.name, other.displayName || other.name].map(letters).includes(letters(shown));
    return shown !== internal && installed.some(isLike) ? `${shown} (${internal})` : shown;
}

async function scriptHash(script: string) {
    const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(script)));
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Keeps grants for installed and still-running scripts. */
export async function cleanPluginPermissionGrants(
    identities: readonly { name: string; script: string }[],
    hash = scriptHash,
) {
    const scripts = new Set(identities.map(({ script }) => script));
    const timeKeys = new Set(identities.flatMap(({ name }) => permissionTimeKeys(name)));
    const hashes = new Set(await Promise.all([...scripts].map(hash)));
    await revokePermissionGrants(
        (key) => !hashes.has(key.split("_", 1)[0]),
        (key) => !timeKeys.has(key),
    );
}
