import { v4 as uuid } from "uuid";
import type { ChatBaseline } from "../../storage/chatStore.svelte";
import { mergeItemCollection } from "../../storage/recordMerge";
import type { PresetScope } from "../../storage/settingsViews.svelte";
import { utf8ByteLength } from "../../storage/utf8ByteLength";
import { textHash } from "../../../../shared/textHash.ts";

export type PluginWriteOptions = { readToken?: string };
export type PluginWriteResult = { applied: boolean; conflicts: string[] };

/** The token is data, so it survives sandbox RPC and ordinary object spreading. */
export const PLUGIN_READ_TOKEN = "__risuReadToken";
/** Kept outside the enumerable database fields and carried separately over RPC. */
export const PLUGIN_STORAGE_REVISION = "__risuPluginStorageRevision";
/** Carried like the storage revision. The sandbox keeps it under a symbol, which a spread copy takes along. */
export const PLUGIN_DATABASE_READ = "__risuPluginDatabaseRead";
export type PluginReadBaseline = Readonly<{
    instance: object;
    kind: "character" | "chat";
    resourceId: string;
    chaId: string;
    epoch: string | undefined;
    owner: string;
    snapshot: Readonly<Record<string, unknown>>;
    summaries: boolean;
    membershipVersion: number;
    order: readonly string[];
    chat?: ChatBaseline;
    revision?: string | null;
    chatTokens?: Readonly<Record<string, string>>;
}>;
export type CapturedPluginRead = Readonly<
    Pick<PluginReadBaseline, "instance" | "kind" | "resourceId" | "chaId"> & {
        token: string;
        baseline: PluginReadBaseline;
    }
>;

// Bound total retained JSON bytes, including field names and provenance, across all API instances.
const MAX_BYTES = 32 * 1024 * 1024;
/**
 * A captured read pins its immutable snapshot even if it is evicted during consent. Its identity
 * fields stay available without materializing the body. `bytes` is the serialized size either way.
 */
const retained = new Map<string, { bytes: number; read: CapturedPluginRead }>();
const instances = new WeakSet<object>();
const consumed = new WeakSet<CapturedPluginRead>();
let retainedBytes = 0;

function drop(token: string) {
    const entry = retained.get(token);
    if (entry) retainedBytes -= entry.bytes;
    retained.delete(token);
}

function freeze<T>(value: T): T {
    if (value && typeof value === "object") {
        for (const child of Object.values(value)) freeze(child);
        Object.freeze(value);
    }
    return value;
}

export function openPluginReads(instance: object) {
    instances.add(instance);
}

export function revokePluginReads(instance: object) {
    instances.delete(instance);
    for (const [token, entry] of retained) if (entry.read.instance === instance) drop(token);
}

/**
 * Retains an immutable serialized snapshot of the read, detached from `baseline` before this returns;
 * an oversized read gets a token which cannot authorize a write.
 */
export function rememberPluginRead(baseline: PluginReadBaseline): string {
    const token = uuid();
    const { instance, ...data } = baseline;
    if (!instances.has(instance)) return token;
    let snapshot: string | PluginReadBaseline = JSON.stringify(data);
    const bytes = utf8ByteLength(snapshot) + token.length + 128;
    if (bytes > MAX_BYTES) return token;
    while (retainedBytes + bytes > MAX_BYTES) drop(retained.keys().next().value!);
    const read: CapturedPluginRead = Object.freeze({
        token,
        instance,
        kind: data.kind,
        resourceId: data.resourceId,
        chaId: data.chaId,
        get baseline(): PluginReadBaseline {
            if (typeof snapshot === "string") {
                const parsed: Omit<PluginReadBaseline, "instance"> = JSON.parse(snapshot);
                snapshot = Object.freeze({ ...freeze(parsed), instance });
            }
            return snapshot;
        },
    });
    retained.set(token, { bytes, read });
    retainedBytes += bytes;
    return token;
}

/**
 * Capture before awaiting consent. Eviction during that wait does not replace the captured read. The
 * first use of the body builds its frozen copy, shared across all captures.
 */
export function capturePluginRead(instance: object, token: unknown): CapturedPluginRead | undefined {
    if (typeof token !== "string") return;
    const read = retained.get(token)?.read;
    return read && pluginReadAvailable(instance, read) ? read : undefined;
}

export function pluginReadAvailable(instance: object, read: CapturedPluginRead): boolean {
    return instances.has(instance) && read.instance === instance && !consumed.has(read);
}

/** Refusals never consume a read, and consuming an older token never deletes a newer read. */
export function consumePluginRead(read: CapturedPluginRead) {
    consumed.add(read);
    drop(read.token);
}

/** Only an unmodified postMessage argument can supply private, already detached database values. */
export const RPC_DATABASE_INPUT = Symbol("rpcDatabaseInput");

/**
 * Strip transport-only properties. On the RPC path check that the value is a tree of plain data
 * during the same walk. A repeated object may be shared with another key, and even a discarded token
 * or a named property of an array could contain a value that requires transfer.
 */
function stripTokens(value: unknown, seen: WeakSet<object>, plainOnly: boolean): boolean {
    if (!value || typeof value !== "object") return true;
    if (seen.has(value)) return !plainOnly;
    seen.add(value);
    const array = Array.isArray(value);
    if (!array) {
        const record = value as Record<string, unknown>;
        if (
            plainOnly &&
            (Object.getPrototypeOf(value) !== Object.prototype || typeof record[PLUGIN_READ_TOKEN] === "object")
        )
            return false;
        delete record[PLUGIN_READ_TOKEN];
    }
    for (const child of array && !plainOnly ? value : Object.values(value)) {
        if (!stripTokens(child, seen, plainOnly)) return false;
    }
    return true;
}

export function stripPluginReadTokens<T>(value: T, seen = new WeakSet<object>()): T {
    stripTokens(value, seen, false);
    return value;
}

/** Keep native clone/refusal semantics per key for direct callers, aliases and non-plain RPC data. */
export function takeDatabaseValue(value: unknown, rpcObjects?: WeakSet<object>): unknown {
    if (rpcObjects && stripTokens(value, rpcObjects, true)) return value;
    return stripPluginReadTokens(structuredClone(value));
}

/**
 * What a save of a database read is compared with, for the keys without a token or revision of their own. It keeps
 * prints of the values (`databaseValuePrint`), so many reads of a large module list cost little.
 */
export type PluginDatabaseRead = Readonly<{
    /** The presets its preset settings came from, where changed ones are saved. */
    scope: PresetScope;
    /** What the plugin's object holds per key: the value read, then the one it last saved. */
    copy: Record<string, string>;
    /** What the app held per key at that time. Another value there now is a newer edit. */
    app: Record<string, string>;
}> & {
    /** The persona this client had selected at that time. The plugin's index can name another: the open chat's own. */
    persona?: string;
};

/** Enough that a plugin polling its data does not push out the read of a save that waits for an answer. */
const MAX_DATABASE_READS = 500;

/** Adds a read to those of its API instance and returns the token its object carries. The oldest one makes room. */
export function rememberDatabaseRead(reads: Map<string, PluginDatabaseRead>, read: PluginDatabaseRead): string {
    const token = uuid();
    reads.set(token, read);
    if (reads.size > MAX_DATABASE_READS) reads.delete(reads.keys().next().value!);
    return token;
}

/** The read a save's object came from. It counts as the newest again: a plugin can save one object for hours. */
export function databaseReadOf(reads: Map<string, PluginDatabaseRead>, token: string): PluginDatabaseRead | undefined {
    const read = reads.get(token);
    if (read && reads.delete(token)) reads.set(token, read);
    return read;
}

/** The lists a save merges by entry id (`mergeDatabaseList`). Their print holds the id and the hash of every entry. */
export function isMergedDatabaseList(key: string): key is "personas" | "modules" {
    return key === "personas" || key === "modules";
}

/** A value that is no JSON data has no hash: it counts as changed, and its setter refuses it. */
function hashOf(value: unknown): string {
    try {
        return textHash(JSON.stringify(value) ?? "");
    } catch {
        return "";
    }
}

/** Two prints of a key differ when its value changed. */
export function databaseValuePrint(key: string, value: unknown): string {
    if (!isMergedDatabaseList(key)) return hashOf(value);
    return JSON.stringify((Array.isArray(value) ? value : []).map((entry) => [entry?.id, hashOf(entry)]));
}

/**
 * Merges a list that the plugin (`incoming`) and somebody else (`current`) changed since the read with the print
 * `read`. Null when both changed the same entry or the order, or an entry has no id. The entry that was read is the
 * one that either side left alone; one that both changed is unlike either.
 */
export function mergeDatabaseList(key: string, read: string, current: unknown, incoming: unknown) {
    if (!isMergedDatabaseList(key) || !Array.isArray(current) || !Array.isArray(incoming)) return null;
    const entries = [...current, ...incoming];
    const base = (JSON.parse(read) as [string, string][]).map(
        ([id, hash]) => entries.find((entry) => entry?.id === id && hashOf(entry) === hash) ?? { id },
    );
    return mergeItemCollection(key, base, current, incoming);
}
