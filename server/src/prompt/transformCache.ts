import { createHash } from "node:crypto";
import type { Chat, Database } from "../../../shared/database.ts";
import type { GenerationClientEnv } from "../../../shared/jobs.ts";
import type { TransformEmotion } from "../../../shared/transform.ts";

/** Reads belong to one target, including both sides of a plugin continuation. */
export type DisplayReadTracker = {
    readViewport: boolean;
    readBrowserLanguage: boolean;
    readTranscript: boolean;
    scriptStateKeys: Set<string> | "all";
    globalVarKeys: Set<string> | "all";
    volatile: boolean;
};

export const createDisplayReadTracker = (): DisplayReadTracker => ({
    readViewport: false,
    readBrowserLanguage: false,
    readTranscript: false,
    scriptStateKeys: new Set(),
    globalVarKeys: new Set(),
    volatile: false,
});

/** Bound retained key names even when a script constructs many different variable reads. */
export function recordDisplayKey(
    tracker: DisplayReadTracker | undefined,
    kind: "scriptStateKeys" | "globalVarKeys",
    key: string,
): void {
    if (!tracker || tracker[kind] === "all") return;
    tracker[kind].add(key);
    if (tracker[kind].size > 256) tracker[kind] = "all";
}

/** Readers outside the classified inventory must conservatively depend on all mutable inputs. */
export function markDisplayFallback(tracker: DisplayReadTracker | undefined): void {
    if (!tracker) return;
    tracker.readTranscript = true;
    tracker.scriptStateKeys = "all";
    tracker.globalVarKeys = "all";
    tracker.readViewport = true;
    tracker.readBrowserLanguage = true;
    tracker.volatile = true;
}

/** Loaded immutable maps, never a target's writable overlay or a finish-time store read. */
export type DisplayReadInputs = Readonly<{
    chatRevision: string;
    viewport: GenerationClientEnv["viewport"] | undefined;
    browserLanguage: string | undefined;
    scriptstate: Chat["scriptstate"];
    chatGlobals: Chat["GLGlobalVariables"];
    globals: Database["globalChatVariables"];
}>;

type KeyGuard = string | readonly (readonly [string, string])[];
export type ReadGuard = {
    readTranscript: boolean;
    volatile: boolean;
    chatRevision?: string;
    viewport?: string;
    browserLanguage?: string;
    scriptstate: KeyGuard;
    globals: KeyGuard;
};

const digest = (value: unknown): string =>
    createHash("sha256")
        .update(
            JSON.stringify(value, (_key, entry: unknown) =>
                entry && typeof entry === "object" && !Array.isArray(entry)
                    ? Object.fromEntries(Object.entries(entry).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
                    : entry,
            ),
        )
        .digest("hex");

type VariableMap = Readonly<Record<string, unknown>> | null | undefined;
// Preserve absence, null, empty text and an explicitly undefined value in each raw map.
const slot = (map: VariableMap, key: string) => [!!map && Object.hasOwn(map, key), typeof map?.[key], map?.[key]];
const mapValue = (map: VariableMap) => [typeof map, map];

type VariableDigests = {
    maps: VariableMap[];
    keys: Map<string, string>;
    all?: string;
};
type EnvironmentInput = "chatRevision" | "viewport" | "browserLanguage";
type ReadDigests = {
    environment: Partial<Record<EnvironmentInput, string>>;
    scriptstate: VariableDigests;
    globals: VariableDigests;
};

/** A transcript's immutable inputs can outlive one probe. Bound the keys retained for repeated reads. */
const MAX_DIGEST_KEYS = 256;
const MAX_DIGEST_KEY_LENGTH = 256;
const inputDigests = new WeakMap<DisplayReadInputs, ReadDigests>();
function readDigests(inputs: DisplayReadInputs): ReadDigests {
    let memo = inputDigests.get(inputs);
    if (!memo) {
        memo = {
            environment: {},
            scriptstate: { maps: [inputs.scriptstate], keys: new Map() },
            globals: { maps: [inputs.chatGlobals, inputs.globals], keys: new Map() },
        };
        inputDigests.set(inputs, memo);
    }
    return memo;
}

const environmentDigest = (inputs: DisplayReadInputs, memo: ReadDigests, key: EnvironmentInput): string =>
    (memo.environment[key] ??= digest(
        key === "viewport"
            ? (inputs.viewport ?? { width: 0, height: 0 })
            : key === "browserLanguage"
              ? (inputs.browserLanguage ?? "en")
              : inputs.chatRevision,
    ));
const keyDigest = (memo: VariableDigests, key: string): string => {
    let hash = memo.keys.get(key);
    if (hash === undefined) {
        hash = digest(memo.maps.map((map) => slot(map, key)));
        if (key.length <= MAX_DIGEST_KEY_LENGTH && memo.keys.size < MAX_DIGEST_KEYS) memo.keys.set(key, hash);
    }
    return hash;
};
const mapDigest = (memo: VariableDigests): string => (memo.all ??= digest(memo.maps.map(mapValue)));
const guardKeys = (keys: Set<string> | "all", memo: VariableDigests): KeyGuard =>
    keys === "all" ? mapDigest(memo) : [...keys].sort().map((key) => [key, keyDigest(memo, key)]);

export function buildReadGuard(tracker: DisplayReadTracker, inputs: DisplayReadInputs): ReadGuard {
    const memo = readDigests(inputs);
    return {
        readTranscript: tracker.readTranscript,
        volatile: tracker.volatile,
        ...(tracker.readTranscript || tracker.volatile
            ? { chatRevision: environmentDigest(inputs, memo, "chatRevision") }
            : {}),
        ...(tracker.readViewport ? { viewport: environmentDigest(inputs, memo, "viewport") } : {}),
        ...(tracker.readBrowserLanguage ? { browserLanguage: environmentDigest(inputs, memo, "browserLanguage") } : {}),
        scriptstate: guardKeys(tracker.scriptStateKeys, memo.scriptstate),
        globals: guardKeys(tracker.globalVarKeys, memo.globals),
    };
}

export const readGuardDigest = (guard: ReadGuard): string => digest(guard);

function matchesGuard(guard: ReadGuard, inputs: DisplayReadInputs): boolean {
    const memo = readDigests(inputs);
    const matchesKeys = (keys: KeyGuard, variables: VariableDigests) =>
        typeof keys === "string"
            ? keys === mapDigest(variables)
            : keys.every(([key, hash]) => hash === keyDigest(variables, key));
    return (
        (guard.chatRevision === undefined || guard.chatRevision === environmentDigest(inputs, memo, "chatRevision")) &&
        (guard.viewport === undefined || guard.viewport === environmentDigest(inputs, memo, "viewport")) &&
        (guard.browserLanguage === undefined ||
            guard.browserLanguage === environmentDigest(inputs, memo, "browserLanguage")) &&
        matchesKeys(guard.scriptstate, memo.scriptstate) &&
        matchesKeys(guard.globals, memo.globals)
    );
}

export type TransformCacheEntry = { key: string; guard: ReadGuard; text: string; emotions: TransformEmotion[] };

/** The keys whose "Re-render" generation is kept (the oldest is forgotten past this). */
const MAX_GENERATIONS = 4096;
const MAX_VARIANTS = 4;

const align8 = (n: number) => Math.ceil(n / 8) * 8;
const utf16Bytes = (value: string | undefined): number => (!value ? 0 : align8(16 + 2 * value.length));
const arrayBytes = (length: number): number => (length > 0 ? 48 + 8 * length : 32);
const guardKeyBytes = (keys: KeyGuard): number =>
    typeof keys === "string"
        ? utf16Bytes(keys)
        : arrayBytes(keys.length) +
          keys.reduce((sum, [key, digest]) => sum + 64 + utf16Bytes(key) + utf16Bytes(digest), 0);

const sizeOf = (stableKey: string, variantKey: string, entry: TransformCacheEntry): number =>
    416 +
    utf16Bytes(stableKey) +
    utf16Bytes(variantKey) +
    utf16Bytes(entry.key) +
    utf16Bytes(entry.text) +
    utf16Bytes(entry.guard.chatRevision) +
    utf16Bytes(entry.guard.viewport) +
    utf16Bytes(entry.guard.browserLanguage) +
    guardKeyBytes(entry.guard.scriptstate) +
    guardKeyBytes(entry.guard.globals) +
    arrayBytes(entry.emotions.length) +
    entry.emotions.reduce((sum, emotion) => sum + 72 + utf16Bytes(emotion.name) + utf16Bytes(emotion.image), 0);

/**
 * The script transform's result cache: an LRU of variants bounded by count and retained bytes, a result
 * over `entryBytes` not kept. A key has a generation: `invalidate` ("Re-render", `noCache`) drops
 * every variant and raises it, and a result computed under an older generation is not stored (`set`
 * with the generation read when its work began), so an older fill finishing late cannot replace
 * the newer one. A key without a generation of its own has the cache's floor; when the oldest
 * generations are forgotten (past `MAX_GENERATIONS`) or the cache is cleared, the floor rises
 * above every generation handed out, so no fill begun before can be stored. One cache per process;
 * `clear` empties it (a new epoch).
 */
export function createTransformCache(
    limits: { entries: number; bytes: number; entryBytes: number } = {
        entries: 2048,
        bytes: 40 * 1024 * 1024,
        entryBytes: 1024 * 1024,
    },
) {
    const entries = new Map<string, { stableKey: string; entry: TransformCacheEntry; size: number }>();
    const variants = new Map<string, Set<string>>();
    const generations = new Map<string, number>();
    /** The generation of a key without one of its own. */
    let floor = 0;
    /** The highest generation handed out. */
    let highest = 0;
    let bytes = 0;
    const generationOf = (key: string) => generations.get(key) ?? floor;
    /** Forgets every key's generation: the floor rises above all of them. */
    const raiseFloor = () => {
        highest++;
        floor = highest;
        generations.clear();
    };

    const remove = (key: string) => {
        const found = entries.get(key);
        if (found) {
            entries.delete(key);
            bytes -= found.size;
            const siblings = variants.get(found.stableKey)!;
            siblings.delete(key);
            if (siblings.size === 0) variants.delete(found.stableKey);
        }
    };

    return {
        get(stableKey: string, inputs: DisplayReadInputs): TransformCacheEntry | undefined {
            for (const key of variants.get(stableKey) ?? []) {
                const found = entries.get(key)!;
                if (!matchesGuard(found.entry.guard, inputs)) continue;
                entries.delete(key);
                entries.set(key, found);
                return found.entry;
            }
            return undefined;
        },
        generation: generationOf,
        invalidate(key: string): void {
            for (const variant of variants.get(key) ?? []) remove(variant);
            if (generations.size >= MAX_GENERATIONS && !generations.has(key)) {
                // Forgetting one key's generation would let a fill begun under it be stored: all go at once.
                raiseFloor();
            }
            highest++;
            generations.delete(key);
            generations.set(key, highest);
        },
        /** Stores `entry` unless the key's generation moved on since `generation` was read. */
        set(key: string, entry: TransformCacheEntry, generation: number): boolean {
            if (generationOf(key) !== generation) {
                return false;
            }
            const variantKey = JSON.stringify([key, readGuardDigest(entry.guard)]);
            const size = sizeOf(key, variantKey, entry);
            remove(variantKey);
            if (size > limits.entryBytes) {
                return false;
            }
            let siblings = variants.get(key);
            if (!siblings) variants.set(key, (siblings = new Set()));
            siblings.add(variantKey);
            entries.set(variantKey, { stableKey: key, entry, size });
            bytes += size;
            if (siblings.size > MAX_VARIANTS) remove(siblings.values().next().value!);
            while (entries.size > limits.entries || bytes > limits.bytes) {
                remove(entries.keys().next().value as string);
            }
            return true;
        },
        clear(): void {
            entries.clear();
            variants.clear();
            raiseFloor();
            bytes = 0;
        },
        get size() {
            return entries.size;
        },
        get bytes() {
            return bytes;
        },
    };
}
