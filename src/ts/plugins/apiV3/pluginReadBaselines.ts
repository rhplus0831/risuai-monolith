import { v4 as uuid } from "uuid";
import type { ChatBaseline } from "../../storage/chatStore.svelte";
import { utf8ByteLength } from "../../storage/utf8ByteLength";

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
