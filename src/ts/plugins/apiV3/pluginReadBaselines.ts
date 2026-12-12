import { v4 as uuid } from "uuid";
import type { ChatBaseline } from "../../storage/chatStore.svelte";

export type PluginWriteOptions = { readToken?: string };
export type PluginWriteResult = { applied: boolean; conflicts: string[] };

/** The token is data, so it survives sandbox RPC and ordinary object spreading. */
export const PLUGIN_READ_TOKEN = "__risuReadToken";
/** Kept outside the enumerable database fields and carried separately over RPC. */
export const PLUGIN_STORAGE_REVISION = "__risuPluginStorageRevision";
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
export type CapturedPluginRead = Readonly<{ token: string; baseline: PluginReadBaseline }>;

// Bound total retained JSON bytes, including field names and provenance, across all API instances.
const MAX_BYTES = 32 * 1024 * 1024;
/**
 * Each read keeps an immutable serialized snapshot (`read` as a JSON string) until a setter first
 * captures its token; that capture replaces the string with the frozen copy, which every later
 * capture returns. `bytes` is the serialized size either way.
 */
const retained = new Map<
    string,
    { token: string; instance: object; bytes: number; read: string | CapturedPluginRead }
>();
const instances = new WeakSet<object>();
const consumed = new WeakSet<CapturedPluginRead>();
let retainedBytes = 0;
const encoder = new TextEncoder();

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
    for (const [token, entry] of retained) if (entry.instance === instance) drop(token);
}

/**
 * Retains an immutable serialized snapshot of the read, detached from `baseline` before this returns;
 * an oversized read gets a token which cannot authorize a write.
 */
export function rememberPluginRead(baseline: PluginReadBaseline): string {
    const token = uuid();
    const { instance, ...data } = baseline;
    if (!instances.has(instance)) return token;
    const json = JSON.stringify(data);
    const bytes = encoder.encode(json).byteLength + token.length + 128;
    if (bytes > MAX_BYTES) return token;
    while (retainedBytes + bytes > MAX_BYTES) drop(retained.keys().next().value!);
    retained.set(token, { token, instance, bytes, read: json });
    retainedBytes += bytes;
    return token;
}

/**
 * Capture before awaiting consent. Eviction during that wait does not replace the captured read. The
 * first capture of a token builds its frozen copy; every later capture returns that same object.
 */
export function capturePluginRead(instance: object, token: unknown): CapturedPluginRead | undefined {
    if (typeof token !== "string") return;
    const entry = retained.get(token);
    // A read of another instance, or of a revoked one, is refused before its snapshot is parsed.
    if (!entry || !instances.has(instance) || entry.instance !== instance) return;
    if (typeof entry.read === "string")
        entry.read = Object.freeze({
            token: entry.token,
            baseline: Object.freeze({ ...freeze(JSON.parse(entry.read)), instance: entry.instance }),
        });
    return pluginReadAvailable(instance, entry.read) ? entry.read : undefined;
}

export function pluginReadAvailable(instance: object, read: CapturedPluginRead): boolean {
    return instances.has(instance) && read.baseline.instance === instance && !consumed.has(read);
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
