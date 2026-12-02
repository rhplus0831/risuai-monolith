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
const retained = new Map<string, { read: CapturedPluginRead; bytes: number }>();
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
    for (const [token, entry] of retained) if (entry.read.baseline.instance === instance) drop(token);
}

/** Retains an immutable host copy; an oversized read gets a token which cannot authorize a write. */
export function rememberPluginRead(baseline: PluginReadBaseline): string {
    const token = uuid();
    const { instance, ...data } = baseline;
    if (!instances.has(instance)) return token;
    const json = JSON.stringify(data);
    const bytes = encoder.encode(json).byteLength + token.length + 128;
    if (bytes > MAX_BYTES) return token;
    while (retainedBytes + bytes > MAX_BYTES) drop(retained.keys().next().value!);
    const read = Object.freeze({ token, baseline: Object.freeze({ ...freeze(JSON.parse(json)), instance }) });
    retained.set(token, { read, bytes });
    retainedBytes += bytes;
    return token;
}

/** Capture before awaiting consent. Eviction during that wait does not replace the captured read. */
export function capturePluginRead(instance: object, token: unknown): CapturedPluginRead | undefined {
    if (typeof token !== "string") return;
    const read = retained.get(token)?.read;
    return read && pluginReadAvailable(instance, read) ? read : undefined;
}

export function pluginReadAvailable(instance: object, read: CapturedPluginRead): boolean {
    return instances.has(instance) && read.baseline.instance === instance && !consumed.has(read);
}

/** Refusals never consume a read, and consuming an older token never deletes a newer read. */
export function consumePluginRead(read: CapturedPluginRead) {
    consumed.add(read);
    drop(read.token);
}

/** Remove transport-only properties before external data is validated or persisted. */
export function stripPluginReadTokens<T>(value: T, seen = new WeakSet<object>()): T {
    if (value && typeof value === "object" && !seen.has(value)) {
        seen.add(value);
        if (Array.isArray(value)) for (const entry of value) stripPluginReadTokens(entry, seen);
        else {
            delete (value as Record<string, unknown>)[PLUGIN_READ_TOKEN];
            for (const child of Object.values(value)) stripPluginReadTokens(child, seen);
        }
    }
    return value;
}
