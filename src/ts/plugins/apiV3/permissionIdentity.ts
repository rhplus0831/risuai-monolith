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
] as const;

export const permissionTimeKeys = (name: string) =>
    pluginPermissions.map((permission) => `${name}_${permission}_lastGrantTime`);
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
