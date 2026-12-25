import { textHash } from "../../../shared/textHash.ts";
import { untrack } from "svelte";
import isEqual from "lodash/isEqual";
import { PLUGIN_STORAGE_DICTIONARIES } from "../../../shared/pluginStorage.ts";
import { settings } from "./settingsViews.svelte";
import { detach, MutationValidationError, requireJsonData, requireObject, writeEntries } from "./mutationValidation";
import { batchRecordWrites, pluginStorageRevision } from "./records.svelte";

/**
 * The `pluginStorage` mutations. `pluginCustomStorage` holds shared `setDatabase` custom keys,
 * legacy `_pluginStorage`, owned v3 `_ownedPluginStorage`, and shared `_safeLocalPluginStorage`.
 * Owned data keys are `<plugin name>\u0000<key>`; a separator-free owner key holds `{ legacyHidden: true }`
 * after clear(), leaving the empty user key available. Reads fall through to legacy until clear();
 * writes claim visible legacy keys. Names containing U+0000 use the shared legacy area for every
 * storage call because their owner prefix would be ambiguous. Administrative deletion removes the
 * owner's values and marker; it never claims or deletes legacy keys.
 * Owned writes (`setOwnedPluginStorageItem`) are refused unless the owner is in `settings.plugins`,
 * so a removed plugin still running in another tab cannot restore its deleted data once that tab's
 * `settings.plugins` mirror has received the updated plugin list; removal and clear calls stay allowed.
 * Replacing `pluginCustomStorage` through either database setter removes omitted custom keys but
 * keeps reserved names absent as own keys of the input, retaining their stored values unchanged.
 * A plugin reads and changes only its own entries of `_ownedPluginStorage` that way.
 * Creating, changing and deleting a reserved namespace through a database setter requires a
 * current storage revision. An apparent addition could restore data another plugin deleted.
 * This is the runtime mutation boundary; `src/ts/bootstrap.ts:installBootRecords` installs the
 * server's record unchanged before `src/ts/storage/resourceSync.svelte.ts:startResourceSync` marks it.
 * Each function checks its value (JSON data) and queues the record's write once (`records.svelte.ts`);
 * mutations with multiple writes use one `batchRecordWrites` scope. Reads return
 * detached copies and never create the record. Any string is a valid key: a key
 * that assigning would not store (`__proto__`, or an inherited name such as `constructor`) gets an
 * own property through a rebuilt dictionary (`writeEntries`).
 * Owned key enumeration indexes all owners in one pass per record revision, then caches each
 * owner's visible order: owned keys first, followed by unshadowed legacy keys unless hidden.
 * Count and indexed reads reuse that list; key-list reads return a fresh, mutable copy.
 * Array-shaped namespaces: `dictionary`.
 */

/** Where unowned legacy values live inside `pluginCustomStorage`. */
export const PLUGIN_STORAGE_KEY = "_pluginStorage";
export const OWNED_PLUGIN_STORAGE_KEY = "_ownedPluginStorage";
/** Where the `getLocalPluginStorage()` values live inside `pluginCustomStorage`. */
export const SAFE_LOCAL_PLUGIN_STORAGE_KEY = "_safeLocalPluginStorage";

type Dictionary = Record<string, unknown>;

function storage(): Dictionary {
    settings.pluginStorage ??= {};
    return settings.pluginStorage;
}

/**
 * The dictionary `name` inside `pluginCustomStorage`. A plugin can replace it with any JSON value
 * through `setDatabase` (`setPluginCustomValue`): a list is read as the dictionary of its own entries
 * (its indexes), and turned into that dictionary, entries kept, before a write; any other value is
 * no dictionary and is replaced by an empty one on a write.
 */
function dictionary(name: string, create: true): Dictionary;
function dictionary(name: string, create: false): Dictionary | undefined;
function dictionary(name: string, create: boolean): Dictionary | undefined {
    if (create) {
        const root = storage();
        const current = root[name];
        if (Array.isArray(current)) {
            root[name] = Object.fromEntries(Object.entries(current));
        } else if (typeof current !== "object" || current === null) {
            root[name] = {};
        }
    }
    const value = settings.pluginStorage?.[name];
    if (Array.isArray(value)) {
        // Only the create path installs a dictionary; a read sees the list's entries, not its `length`.
        return Object.fromEntries(Object.entries(value));
    }
    return typeof value === "object" && value !== null ? (value as Dictionary) : undefined;
}

/** Sets `key` of the dictionary `name` inside `pluginCustomStorage` (created on demand). */
function setEntry(name: string, key: string, value: unknown) {
    const existing = dictionary(name, false);
    // Callers already detach JSON data; writeEntries stores it unchanged, or deletes for undefined.
    if (value !== undefined && existing && Object.hasOwn(existing, key) && isEqual(existing[key], value)) return;
    batchRecordWrites(() => {
        const next = writeEntries(dictionary(name, true), [[key, value]]);
        if (next) {
            storage()[name] = next;
        }
    });
}

function removeEntry(name: string, key: string) {
    const values = dictionary(name, false);
    if (values && Object.hasOwn(values, key)) {
        batchRecordWrites(() => {
            delete dictionary(name, true)[key];
        });
    }
}

function readEntry(name: string, key: string): unknown {
    const values = dictionary(name, false);
    return values && Object.hasOwn(values, key) ? detach(values[key]) : null;
}

export type PluginStorageInventoryEntry = { key: string; bytes: number };

function isCustomValue(key: string, value: unknown): boolean {
    return !PLUGIN_STORAGE_DICTIONARIES.some((name) => name === key) || typeof value !== "object" || value === null;
}

/** A size snapshot of the server namespaces. Owned groups include marker-only owners, without exposing markers. */
export function pluginStorageInventory(): {
    custom: PluginStorageInventoryEntry[];
    pluginStorage: PluginStorageInventoryEntry[];
    ownedPluginStorage: Record<string, PluginStorageInventoryEntry[]>;
    safeLocalPluginStorage: PluginStorageInventoryEntry[];
} {
    const encoder = new TextEncoder();
    const entries = (values: Dictionary) =>
        Object.entries(values).map(([key, value]) => ({
            key,
            bytes: encoder.encode(JSON.stringify(value)).byteLength,
        }));
    const custom = Object.fromEntries(
        Object.entries(settings.pluginStorage ?? {}).filter(([key, value]) => isCustomValue(key, value)),
    );
    const owned = new Map<string, PluginStorageInventoryEntry[]>();
    for (const entry of entries(dictionary(OWNED_PLUGIN_STORAGE_KEY, false) ?? {})) {
        const separator = entry.key.indexOf("\u0000");
        const owner = separator === -1 ? entry.key : entry.key.slice(0, separator);
        if (!owned.has(owner)) owned.set(owner, []);
        if (separator !== -1) owned.get(owner)!.push({ ...entry, key: entry.key.slice(separator + 1) });
    }
    return {
        custom: entries(custom),
        pluginStorage: entries(dictionary(PLUGIN_STORAGE_KEY, false) ?? {}),
        ownedPluginStorage: Object.fromEntries(owned),
        safeLocalPluginStorage: entries(dictionary(SAFE_LOCAL_PLUGIN_STORAGE_KEY, false) ?? {}),
    };
}

/** Administrative deletion skips any Custom key that became a namespace after the inventory was shown. */
export function deletePluginCustomValues(keys: readonly string[]) {
    const current = settings.pluginStorage;
    if (!current) return;
    batchRecordWrites(() => {
        for (const key of keys) {
            if (Object.hasOwn(current, key) && isCustomValue(key, current[key])) delete current[key];
        }
    });
}

/** A top-level custom value (a detached copy), or `null`. */
export function getPluginCustomValue(key: string): unknown {
    const values = settings.pluginStorage;
    return values && Object.hasOwn(values, key) ? detach(values[key]) : null;
}

/** A legacy value (a copy), or `null`. */
export function getPluginStorageValue(key: string): unknown {
    return readEntry(PLUGIN_STORAGE_KEY, key);
}

/** The legacy keys, in insertion order. */
export function pluginStorageKeys(): string[] {
    return Object.keys(dictionary(PLUGIN_STORAGE_KEY, false) ?? {});
}

/** Stores a legacy value (JSON data). */
export function setPluginStorageItem(key: string, value: unknown) {
    requireJsonData(key, value);
    setEntry(PLUGIN_STORAGE_KEY, key, detach(value));
}

export function removePluginStorageItem(key: string) {
    removeEntry(PLUGIN_STORAGE_KEY, key);
}

export function clearPluginStorage() {
    batchRecordWrites(() => {
        storage()[PLUGIN_STORAGE_KEY] = {};
    });
}

function legacyHidden(owner: string): boolean {
    const values = dictionary(OWNED_PLUGIN_STORAGE_KEY, false);
    const marker = values && Object.hasOwn(values, owner) ? values[owner] : null;
    return isLegacyHiddenMarker(marker);
}

function isLegacyHiddenMarker(marker: unknown): boolean {
    return typeof marker === "object" && marker !== null && "legacyHidden" in marker && marker.legacyHidden === true;
}

/** Checks owned presence, including a stored null, without reading through to legacy. */
export function hasOwnedPluginStorageItem(owner: string, key: string): boolean {
    if (owner.includes("\u0000")) return false;
    const values = dictionary(OWNED_PLUGIN_STORAGE_KEY, false);
    return values !== undefined && Object.hasOwn(values, `${owner}\u0000${key}`);
}

export function getOwnedPluginStorageValue(owner: string, key: string): unknown {
    if (owner.includes("\u0000")) return getPluginStorageValue(key);
    if (hasOwnedPluginStorageItem(owner, key)) return readEntry(OWNED_PLUGIN_STORAGE_KEY, `${owner}\u0000${key}`);
    return legacyHidden(owner) ? null : getPluginStorageValue(key);
}

export type PluginStorageExpectation = {
    expectedValue?: unknown;
    expectedVersion?: string;
    expectedRevision?: number;
};

/** A detached per-key observation; the version distinguishes missing, legacy and owned values. */
export function readOwnedPluginStorageItem(owner: string, key: string) {
    const value = getOwnedPluginStorageValue(owner, key);
    const owned = hasOwnedPluginStorageItem(owner, key);
    const hidden = !owner.includes("\u0000") && legacyHidden(owner);
    const legacy = dictionary(PLUGIN_STORAGE_KEY, false);
    const inherited = !owned && !hidden && !!legacy && Object.hasOwn(legacy, key);
    const version = textHash(JSON.stringify([owned, inherited, hidden, value]));
    return { value, version, revision: pluginStorageRevision() };
}

function checkOwnedExpectation(owner: string, key: string, expected?: PluginStorageExpectation) {
    if (!expected) return;
    const current = readOwnedPluginStorageItem(owner, key);
    if (
        (Object.hasOwn(expected, "expectedValue") &&
            JSON.stringify(expected.expectedValue) !== JSON.stringify(current.value)) ||
        (expected.expectedVersion !== undefined && expected.expectedVersion !== current.version) ||
        (expected.expectedRevision !== undefined && expected.expectedRevision !== current.revision)
    )
        throw new MutationValidationError(key, "Plugin storage changed since it was read; read it again before saving");
}

function checkStorageRevision(expectedRevision?: number) {
    if (expectedRevision !== undefined && expectedRevision !== pluginStorageRevision())
        throw new MutationValidationError(
            "pluginCustomStorage",
            "Plugin storage changed since it was read; read it again before replacing it",
        );
}

let keyIndexRevision = -1;
const ownedKeyIndex = new Map<string, string[]>();
const visibleKeyIndex = new Map<string, readonly string[]>();
const hiddenLegacyOwners = new Set<string>();
let legacyKeyIndex: string[] = [];

/** Reuses the owner's visible order until any write or installation changes the storage record. */
function visibleOwnedPluginStorageKeys(owner: string): readonly string[] {
    const revision = pluginStorageRevision();
    return untrack(() => {
        if (keyIndexRevision !== revision) {
            ownedKeyIndex.clear();
            visibleKeyIndex.clear();
            hiddenLegacyOwners.clear();
            const owned = dictionary(OWNED_PLUGIN_STORAGE_KEY, false);
            for (const key of Object.keys(owned ?? {})) {
                const separator = key.indexOf("\u0000");
                if (separator === -1) {
                    if (isLegacyHiddenMarker(owned![key])) hiddenLegacyOwners.add(key);
                    continue;
                }
                const name = key.slice(0, separator);
                let keys = ownedKeyIndex.get(name);
                if (!keys) ownedKeyIndex.set(name, (keys = []));
                keys.push(key.slice(separator + 1));
            }
            legacyKeyIndex = pluginStorageKeys();
            keyIndexRevision = revision;
        }
        if (owner.includes("\u0000")) return legacyKeyIndex;
        let keys = visibleKeyIndex.get(owner);
        if (!keys) {
            const owned = ownedKeyIndex.get(owner) ?? [];
            keys = hiddenLegacyOwners.has(owner) ? owned : [...new Set([...owned, ...legacyKeyIndex])];
            visibleKeyIndex.set(owner, keys);
        }
        return keys;
    });
}

/** Fresh, mutable copy: owned keys first, then unshadowed visible legacy keys, each in insertion order. */
export function ownedPluginStorageKeys(owner: string): string[] {
    return [...visibleOwnedPluginStorageKeys(owner)];
}

/** Visible key count, reusing the owner's cached order without copying it. */
export function ownedPluginStorageKeyCount(owner: string): number {
    return visibleOwnedPluginStorageKeys(owner).length;
}

/** A visible key at `index`, or null, reusing the owner's cached order without copying it. */
export function ownedPluginStorageKeyAt(owner: string, index: number): string | null {
    return visibleOwnedPluginStorageKeys(owner)[index] ?? null;
}

/** Throws unless `owner` is installed (enabled or disabled), then writes as the owner. */
export function setOwnedPluginStorageItem(
    owner: string,
    key: string,
    value: unknown,
    expected?: PluginStorageExpectation,
) {
    checkOwnedExpectation(owner, key, expected);
    if (!(settings.plugins ?? []).some((plugin) => plugin.name === owner)) {
        throw new MutationValidationError(key, `${owner} is not installed`);
    }
    if (owner.includes("\u0000")) return setPluginStorageItem(key, value);
    requireJsonData(key, value);
    const copy = detach(value);
    batchRecordWrites(() => {
        setEntry(OWNED_PLUGIN_STORAGE_KEY, `${owner}\u0000${key}`, copy);
        if (!legacyHidden(owner)) removePluginStorageItem(key);
    });
}

export function removeOwnedPluginStorageItem(owner: string, key: string, expected?: PluginStorageExpectation) {
    checkOwnedExpectation(owner, key, expected);
    if (owner.includes("\u0000")) return removePluginStorageItem(key);
    batchRecordWrites(() => {
        deleteOwnedPluginStorageItem(owner, key);
        if (!legacyHidden(owner)) removePluginStorageItem(key);
    });
}

export function clearOwnedPluginStorage(owner: string, expectedRevision?: number) {
    checkStorageRevision(expectedRevision);
    if (owner.includes("\u0000")) return clearPluginStorage();
    batchRecordWrites(() => {
        deleteOwnedPluginStorage(owner);
        setEntry(OWNED_PLUGIN_STORAGE_KEY, owner, { legacyHidden: true });
    });
}

/** Whether an entry of the owned storage is `owner`'s: a value, or the marker of its clear(). */
const ownsEntry = (owner: string, key: string) =>
    !owner.includes("\u0000") && (key === owner || key.startsWith(`${owner}\u0000`));

/** The part of an owned storage that `owner` may read. */
export function ownPluginStorageEntries(owner: string, value: unknown): Dictionary {
    return Object.fromEntries(Object.entries(value ?? {}).filter(([key]) => ownsEntry(owner, key)));
}

/**
 * The owned storage after `owner` hands in `value` for it: its own entries as given, everybody else's as they are
 * stored. `refused`: the value has another entry of somebody else.
 */
export function mergeOwnPluginStorageEntries(owner: string, value: unknown) {
    const stored = Object.entries(dictionary(OWNED_PLUGIN_STORAGE_KEY, false) ?? {});
    const others = Object.fromEntries(stored.filter(([key]) => !ownsEntry(owner, key)));
    const own = ownPluginStorageEntries(owner, value);
    const refused = Object.entries(value ?? {}).some(
        ([key, entry]) => !Object.hasOwn(own, key) && !isEqual(others[key], entry),
    );
    const empty = value === undefined && Object.keys(others).length === 0;
    return { merged: empty ? undefined : { ...(detach(others) as Dictionary), ...own }, refused };
}

/** Administrative deletion touches only the owned entry, even when a legacy value has the same key. */
export function deleteOwnedPluginStorageItem(owner: string, key: string) {
    if (!owner.includes("\u0000")) removeEntry(OWNED_PLUGIN_STORAGE_KEY, `${owner}\u0000${key}`);
}

/** Removes an owner's data and clear marker, including after uninstall. Shared legacy data stays. */
export function deleteOwnedPluginStorage(owner: string) {
    if (owner.includes("\u0000")) return;
    const prefix = `${owner}\u0000`;
    batchRecordWrites(() => {
        for (const key of Object.keys(dictionary(OWNED_PLUGIN_STORAGE_KEY, false) ?? {})) {
            if (key === owner || key.startsWith(prefix)) removeEntry(OWNED_PLUGIN_STORAGE_KEY, key);
        }
    });
}

/** Moves a legacy entry into an owner, even if that owner has hidden legacy reads. */
export function assignLegacyPluginStorageItem(owner: string, key: string): boolean {
    if (owner.includes("\u0000")) return false;
    const legacy = dictionary(PLUGIN_STORAGE_KEY, false);
    if (!legacy || !Object.hasOwn(legacy, key)) return false;
    requireJsonData(key, legacy[key]);
    const value = detach(legacy[key]);
    batchRecordWrites(() => {
        setEntry(OWNED_PLUGIN_STORAGE_KEY, `${owner}\u0000${key}`, value);
        removePluginStorageItem(key);
    });
    return true;
}

/** A `getLocalPluginStorage()` value (a copy), or `null`. */
export function getSafeLocalPluginValue(key: string): unknown {
    return readEntry(SAFE_LOCAL_PLUGIN_STORAGE_KEY, key);
}

/** Whether `getLocalPluginStorage()` holds `key`. */
export function hasSafeLocalPluginValue(key: string): boolean {
    const values = dictionary(SAFE_LOCAL_PLUGIN_STORAGE_KEY, false);
    return values !== undefined && Object.hasOwn(values, key);
}

export function safeLocalPluginKeys(): string[] {
    return Object.keys(dictionary(SAFE_LOCAL_PLUGIN_STORAGE_KEY, false) ?? {});
}

/** Stores a `getLocalPluginStorage()` value (JSON data). */
export function setSafeLocalPluginValue(key: string, value: unknown) {
    requireJsonData(key, value);
    setEntry(SAFE_LOCAL_PLUGIN_STORAGE_KEY, key, detach(value));
}

export function removeSafeLocalPluginValue(key: string) {
    removeEntry(SAFE_LOCAL_PLUGIN_STORAGE_KEY, key);
}

export function clearSafeLocalPluginStorage() {
    batchRecordWrites(() => {
        storage()[SAFE_LOCAL_PLUGIN_STORAGE_KEY] = {};
    });
}

/** Without a revision we cannot distinguish a new entry from an old copy of a deleted entry. */
function checkNamespaceChange(key: string, value: unknown, expectedRevision?: number) {
    if (expectedRevision === undefined && !isEqual(settings.pluginStorage?.[key], value)) {
        throw new MutationValidationError(key, "Changing a storage namespace requires its observed revision");
    }
}

/** Stores a top-level custom key, or removes it for `undefined`. */
export function setPluginCustomValue(key: string, value: unknown, expectedRevision?: number) {
    checkStorageRevision(expectedRevision);
    requireJsonData(key, value, true);
    const normalizedValue = detach(value);
    if (PLUGIN_STORAGE_DICTIONARIES.some((name) => name === key)) {
        checkNamespaceChange(key, normalizedValue, expectedRevision);
    }
    if (value === undefined) {
        const current = settings.pluginStorage;
        if (current && Object.hasOwn(current, key)) {
            delete current[key];
        }
        return;
    }
    const current = settings.pluginStorage;
    if (current && Object.hasOwn(current, key) && isEqual(current[key], normalizedValue)) return;
    batchRecordWrites(() => {
        const next = writeEntries(storage(), [[key, normalizedValue]]);
        if (next) {
            settings.pluginStorage = next;
        }
    });
}

/**
 * Replaces the top-level custom keys through a plugin's `setDatabase` or `setDatabaseLite`.
 * Omitted reserved names stay intact. Check every supplied namespace before replacing the record.
 */
export function replacePluginCustomStorage(value: unknown, expectedRevision?: number) {
    checkStorageRevision(expectedRevision);
    const current = settings.pluginStorage;
    // getDatabase returns an own undefined value when this tab has no storage record yet.
    if (value === undefined && current === undefined && expectedRevision !== undefined) return;
    requireObject("pluginCustomStorage", value);
    requireJsonData("pluginCustomStorage", value);
    const next = detach(value);
    for (const name of PLUGIN_STORAGE_DICTIONARIES) {
        if (Object.hasOwn(value, name)) checkNamespaceChange(name, next[name], expectedRevision);
        else if (current && Object.hasOwn(current, name)) next[name] = current[name];
    }
    if (isEqual(current, next)) return;
    settings.pluginStorage = next;
}
