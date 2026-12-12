import { maskedSecret } from "../../../shared/llmSecrets.ts";
import { secretStatus, setSecret } from "./llmSecrets.svelte";
import { readSettingsRoot, writeSettingsRoot } from "./settingsViews.svelte";
import localforage from "localforage";
import type { Database } from "../../../shared/database.ts";
import { MAX_BODY_BYTES } from "../../../shared/assetBatch.ts";
import { RESOURCE_KIND, SINGLETON_RESOURCE_ID } from "../../../shared/resources.ts";
import {
    hasPermissionGrant,
    getLastGrantTime,
    loadPluginPermissions,
    recordPermissionGrants,
} from "../plugins/apiV3/permissionStore";
import { isJsonValue } from "../plugins/pluginSafeClass";
import {
    hasSafeLocalPluginValue,
    SAFE_LOCAL_PLUGIN_STORAGE_KEY,
    setSafeLocalPluginValue,
} from "./pluginStorageStore.svelte";
import {
    getInlayMetadata,
    repairInlayMedia,
    setInlayAsset,
    verifyInlay,
    type InlayAsset,
} from "../process/files/inlays";
import { readWithDeadline } from "./readDeadline";
import { getResource, ResourceEpochMismatchError } from "./resourceClient";
import { waitForResourceFlush } from "./resourceFlushWait";
import { beginMutationScope, flushResources } from "./resourceSync.svelte";

/**
 * Moves user data that older versions kept only in this browser to the server, once per boot:
 * inlays, `SafeLocalPluginStorage` values, v3 plugin permission grants, the Iris dialogue, and the
 * Google search credentials. Per entry: when the server already holds it, the server copy wins;
 * otherwise the entry is written, read back from the server and compared, and only then deleted
 * locally. A local entry is deleted only when it still holds the value that was imported (another
 * tab may have changed it meanwhile). Plugin storage and settings wait up to 30 seconds each for
 * saves and verification reads, leaving the local entries for the next boot if either times out. Permission
 * grants merge only once per browser; later boots only clean up leftovers so revoked grants stay revoked.
 * A restore meanwhile (412) stops the import.
 */

const LOCAL_PREFIX = "safe_plugin_";
const PERMISSIONS_IMPORTED_KEY = "risu_legacy_plugin_permissions_imported";
const VERIFICATION_READ_DEADLINE_MS = 30_000;

/** Open only listed databases when the browser can enumerate the IndexedDB driver's stores. */
async function listedDatabases() {
    try {
        if (typeof indexedDB === "undefined" || !indexedDB.databases || localforage.driver() !== localforage.INDEXEDDB)
            return;
        const names = new Set((await indexedDB.databases()).map((database) => database.name));
        if (!names.has(undefined)) return names;
    } catch {
        // The browser may allow LocalForage reads but refuse database enumeration.
    }
}

async function entries(instance: LocalForage): Promise<[string, unknown][]> {
    const list: [string, unknown][] = [];
    await instance.iterate((value, key) => {
        list.push([key, value]);
    });
    return list;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
    if (a.byteLength !== b.byteLength) {
        return false;
    }
    for (let index = 0; index < a.byteLength; index += 1) {
        if (a[index] !== b[index]) {
            return false;
        }
    }
    return true;
}

/** Structural equality of two LocalForage values (a Blob by type and bytes; objects and arrays by content). */
export async function sameLocalValue(a: unknown, b: unknown): Promise<boolean> {
    if (a instanceof Blob || b instanceof Blob) {
        if (!(a instanceof Blob && b instanceof Blob) || a.size !== b.size || a.type !== b.type) {
            return false;
        }
        const [first, second] = await Promise.all([a.arrayBuffer(), b.arrayBuffer()]);
        return sameBytes(new Uint8Array(first), new Uint8Array(second));
    }
    if (a !== null && b !== null && typeof a === "object" && typeof b === "object") {
        if (Array.isArray(a) !== Array.isArray(b)) {
            return false;
        }
        const keys = Object.keys(a);
        if (keys.length !== Object.keys(b).length) {
            return false;
        }
        for (const key of keys) {
            if (
                !Object.hasOwn(b, key) ||
                !(await sameLocalValue((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]))
            ) {
                return false;
            }
        }
        return true;
    }
    return Object.is(a, b);
}

/** Deletes a legacy entry only if it still holds the value that was imported; otherwise it stays for the next boot. */
async function removeIfUnchanged(legacy: LocalForage, key: string, imported: unknown) {
    const current = await legacy.getItem(key);
    if (await sameLocalValue(current, imported)) {
        await legacy.removeItem(key);
    } else {
        console.warn(`[Import] ${key} changed in this browser while it was being moved; it stays for the next boot.`);
    }
}

/** The section record that holds each imported field (`SECTION_FIELDS`). */
const importedFieldSection = {
    irisDialogue: RESOURCE_KIND.ui,
    googleSearchCredentials: RESOURCE_KIND.secrets,
} as const;

async function readServerField<K extends keyof typeof importedFieldSection>(field: K): Promise<unknown> {
    const record = await readWithDeadline(VERIFICATION_READ_DEADLINE_MS, "Import verification timed out", (signal) =>
        getResource<Partial<Database>>(importedFieldSection[field], SINGLETON_RESOURCE_ID, { signal }),
    );
    return record?.data?.[field];
}

/** Check the raw /api/write size before reading a Blob or decoding a legacy data URI. */
function exceedsMediaLimit({ type, data }: InlayAsset): boolean {
    if (type === "signature") return false;
    if (typeof data !== "string") return data.size > MAX_BODY_BYTES;

    // atob ignores ASCII whitespace and trailing padding. Count without copying the payload.
    const start = data.indexOf(",") + 1;
    let excess = data.length - start - Math.ceil((MAX_BODY_BYTES * 4) / 3);
    const ignored = /[=\t\n\f\r ]/g;
    ignored.lastIndex = start;
    while (excess > 0 && ignored.test(data)) excess--;
    return excess > 0;
}

/** The server copy wins once both its metadata and media have been verified. */
async function importInlay(id: string, asset: InlayAsset): Promise<boolean> {
    const existing = await getInlayMetadata(id);
    if (existing && (await verifyInlay(id, existing))) return true;
    if (exceedsMediaLimit(asset)) {
        console.warn(`[Import] Inlay ${id} exceeds the upload limit and stays in this browser.`);
        return false;
    }
    if (existing) {
        // A partially restored archive may have metadata alone. Repair only with matching media.
        if ((await repairInlayMedia(id, asset)) && (await verifyInlay(id, existing))) return true;
        console.warn(`[Import] Inlay ${id} exists on the server without its media; the browser copy is kept.`);
        return false;
    }
    await setInlayAsset(id, asset);
    const written = await getInlayMetadata(id);
    return written !== null && (await verifyInlay(id, written));
}

async function importInlays(legacy: LocalForage) {
    for (const [id, value] of await entries(legacy)) {
        const asset = value as InlayAsset | null;
        if (!asset || typeof asset !== "object" || !asset.type) {
            continue;
        }
        try {
            if (await importInlay(id, asset)) {
                await removeIfUnchanged(legacy, id, value);
            }
        } catch (error) {
            if (error instanceof ResourceEpochMismatchError) throw error;
            console.error(`[Import] Moving inlay ${id} failed. It stays in this browser.`, error);
        }
    }
}

async function importSafeLocalPluginStorage(legacy: LocalForage) {
    const moved: [string, string, unknown][] = [];
    for (const [localKey, value] of await entries(legacy)) {
        if (!localKey.startsWith(LOCAL_PREFIX)) {
            continue;
        }
        const key = localKey.slice(LOCAL_PREFIX.length);
        if (!isJsonValue(value)) {
            console.warn(`[Import] Plugin storage value ${key} is not JSON; it stays in this browser.`);
            continue;
        }
        if (!hasSafeLocalPluginValue(key)) {
            setSafeLocalPluginValue(key, JSON.parse(JSON.stringify(value)));
        }
        moved.push([localKey, key, value]);
    }
    if (moved.length === 0) {
        return;
    }
    await waitForResourceFlush(flushResources());
    const server = await readWithDeadline(VERIFICATION_READ_DEADLINE_MS, "Import verification timed out", (signal) =>
        getResource<Record<string, unknown>>(RESOURCE_KIND.pluginStorage, SINGLETON_RESOURCE_ID, { signal }),
    );
    const saved = (server?.data?.[SAFE_LOCAL_PLUGIN_STORAGE_KEY] ?? {}) as Record<string, unknown>;
    for (const [localKey, key, value] of moved) {
        // Present on the server (ours, or the server's own value that won) → the local copy can go.
        if (Object.hasOwn(saved, key)) {
            await removeIfUnchanged(legacy, localKey, value);
        }
    }
}

/** Imports grants once; a durable device marker prevents leftover legacy entries restoring revocations. */
async function importPermissions(legacy: LocalForage) {
    const list = await entries(legacy);
    if (list.length === 0) {
        return;
    }
    let alreadyImported = false;
    try {
        alreadyImported = Boolean(localStorage.getItem(PERMISSIONS_IMPORTED_KEY));
    } catch (error) {
        console.warn("[Import] Could not read permission-import marker:", error);
    }
    if (alreadyImported) {
        for (const [key, value] of list) {
            await removeIfUnchanged(legacy, key, value);
        }
        return;
    }
    const grants: string[] = [];
    const lastGrantTime: Record<string, number> = {};
    for (const [key, value] of list) {
        if (key.endsWith("_lastGrantTime") && typeof value === "number") {
            lastGrantTime[key] = value;
        } else if (value === true) {
            grants.push(key);
        }
    }
    await recordPermissionGrants({ grants, lastGrantTime });
    await loadPluginPermissions();
    try {
        localStorage.setItem(PERMISSIONS_IMPORTED_KEY, "1");
    } catch (error) {
        console.warn("[Import] Could not write permission-import marker:", error);
    }
    for (const [key, value] of list) {
        const kept =
            key.endsWith("_lastGrantTime") && typeof value === "number"
                ? (getLastGrantTime(key) ?? -Infinity) >= value
                : value === true
                  ? hasPermissionGrant(key)
                  : true;
        if (kept) {
            await removeIfUnchanged(legacy, key, value);
        }
    }
}

async function importGoogleCredentials(legacy: LocalForage) {
    const legacyKey = "google-search-creds";
    const value = await legacy.getItem(legacyKey);
    if (!isGoogleCredentials(value)) return;
    const path = { kind: "nested", field: "googleSearchCredentials" } as const;
    const status = secretStatus(path, "secrets");
    const scope = beginMutationScope();
    const importing = !status.set;
    if (importing) {
        writeSettingsRoot("googleSearchCredentials", { apiKey: "", searchEngineId: value.searchEngineId });
        setSecret(path, value.apiKey, "secrets");
    }
    const result = await waitForResourceFlush(flushResources({ scope }));
    if ([...result.discarded, ...result.refused].includes("secrets/main")) return;
    const saved = await readServerField("googleSearchCredentials");
    if (!saved || typeof saved !== "object") return;
    const stored = saved as Record<string, unknown>;
    const acknowledged = maskedSecret({ googleSearchCredentials: stored }, path, "secrets").set;
    if (acknowledged && (!importing || stored.searchEngineId === value.searchEngineId)) {
        await removeIfUnchanged(legacy, legacyKey, value);
    }
}

async function importSectionField<K extends keyof typeof importedFieldSection>(
    field: K,
    legacy: LocalForage,
    legacyKey: string,
    accept: (value: unknown) => value is NonNullable<Database[K]>,
) {
    const value = await legacy.getItem(legacyKey);
    if (value === null) {
        return;
    }
    if (!accept(value)) {
        return;
    }
    if (readSettingsRoot(field) === undefined) {
        writeSettingsRoot(field, JSON.parse(JSON.stringify(value)));
        await waitForResourceFlush(flushResources());
    }
    if ((await readServerField(field)) !== undefined) {
        await removeIfUnchanged(legacy, legacyKey, value);
    }
}

function isDialogue(value: unknown): value is NonNullable<Database["irisDialogue"]> {
    return (
        Array.isArray(value) &&
        value.every(
            (line) =>
                line && typeof line === "object" && typeof line.speaker === "string" && typeof line.text === "string",
        )
    );
}

function isGoogleCredentials(value: unknown): value is NonNullable<Database["googleSearchCredentials"]> {
    return (
        !!value &&
        typeof value === "object" &&
        typeof (value as { apiKey?: unknown }).apiKey === "string" &&
        typeof (value as { searchEngineId?: unknown }).searchEngineId === "string"
    );
}

/**
 * Runs every import step; one failing step does not stop the others (except a restore). Boot
 * (`src/ts/bootstrap.ts`) awaits it before loading plugins, so a plugin reads its moved values.
 */
export async function importBrowserLocalData() {
    const databases = await listedDatabases();
    const steps: [name: string, database: string, step: (legacy: LocalForage) => Promise<void>, store?: string][] = [
        ["inlays", "inlay", importInlays],
        ["plugin storage", "plugin", importSafeLocalPluginStorage],
        ["plugin permissions", "plugin_permissions", importPermissions],
        [
            "Iris dialogue",
            "iris_dialogues",
            (legacy) => importSectionField("irisDialogue", legacy, "current_dialogue", isDialogue),
        ],
        ["Google search credentials", "google-search-credentials", importGoogleCredentials, "credentials"],
    ];
    // Earlier boots can leave all five databases present but empty. Overlap only their opens.
    // Observe errors immediately, even for a later step that a restore might prevent us reaching.
    const opening = steps
        .filter(([, database]) => !databases || databases.has(database))
        .map(async ([name, database, step, storeName = database]) => {
            try {
                const legacy = localforage.createInstance({ name: database, storeName });
                await legacy.ready();
                return { name, legacy, step };
            } catch (error) {
                return { name, error };
            }
        });
    for (const pending of opening) {
        const prepared = await pending;
        try {
            if ("error" in prepared) throw prepared.error;
            await prepared.step(prepared.legacy);
        } catch (error) {
            if (error instanceof ResourceEpochMismatchError) {
                throw error;
            }
            console.error(`[Import] Moving ${prepared.name} to the server failed; it stays in this browser.`, error);
        }
    }
    // Obsolete caches of the removed save codec and the old proxy-auth token copy.
    try {
        if (!databases || databases.has("risuSaveCache")) await localforage.dropInstance({ name: "risuSaveCache" });
    } catch {}
    try {
        localStorage.removeItem("risuauth");
    } catch {}
    // The models of the removed Bergamot translator. Not awaited: another open tab can block the
    // delete, and boot must not wait for it (a later boot tries again).
    try {
        if (typeof indexedDB !== "undefined") {
            const request = indexedDB.deleteDatabase("firefox-translations-models");
            request.onerror = (event) => event.preventDefault();
        }
    } catch {}
}
