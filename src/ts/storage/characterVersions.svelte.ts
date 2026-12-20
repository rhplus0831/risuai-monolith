import { untrack } from "svelte";
import { SvelteMap } from "svelte/reactivity";
import { v4 } from "uuid";
// First among the tab's modules: `effectiveCharacterState` reads it before any import below, which
// are in an import cycle with their own readers of this module (the parser's and the stores' module
// effects). Those effects can run while this module is still importing, when nothing is selected.
import { selection } from "./selection.svelte";
import { language } from "src/lang";
import {
    CARD_SNAPSHOT_FIELDS,
    type CharacterVersion,
    type CharacterVersionActivateAnswer,
    type CharacterVersionActivateRefusal,
    type CharacterVersionActivateRequest,
    type CharacterVersionDeleteAnswer,
    type CharacterVersionDeleteRefusal,
    type CharacterVersionDeleteRequest,
    type CharacterVersionMergeAnswer,
    type CharacterVersionMergeRefusal,
    type CharacterVersionMergeRequest,
} from "../../../shared/characterVersions.ts";
import { compareRevision, RESOURCE_KIND } from "../../../shared/resources.ts";
import { isPlainObject } from "../../../shared/valueKinds.ts";
import {
    addCharacter,
    characterList,
    selectCharacter,
    selectedCharacter,
    type AnyClientCharacter,
} from "./characterStore.svelte";
import { chatCharacterVersionId, currentChatRef, type ChatRef } from "./chatStore.svelte";
import { characterIndex } from "./records.svelte";
import { readWithDeadline } from "./readDeadline";
import { changeCharacterVersions, getResourceEpoch, readRefs } from "./resourceClient";

/**
 * The tab's side of character versions. A chat pinned to a version snapshot
 * (`Chat.characterVersionId`) uses its owner's record (the head) under that snapshot's card, as the
 * server's jobs do (`server/src/jobs/effectiveCharacter.ts`). This module holds the snapshots the
 * tab has read, builds that effective character, and calls the lifecycle routes.
 *
 * Snapshots: `characterVersions` records are in no boot and no mirror. Each is read by id on first
 * use (`readRefs`, one read in flight per id) into a reactive cache whose entries are `ready` (the
 * record), `missing` (the server has no such record), or `failed` (the read did not answer). An id
 * with no entry is not loaded. A failed entry is never reported as a missing snapshot; it is read
 * again on an explicit request (`loadCharacterVersion`, `resolveEffectiveCharacter`), after a live
 * update or a reconnect, and by a short bounded backoff. Live updates reach the cache through
 * `noteRemoteCharacterVersion` and `reconcileCharacterVersions` (the kind's remote owner,
 * registered in `bootstrap.ts`); a read that began before one of them does not fill the cache. An
 * entry read under another database epoch counts as not loaded.
 *
 * The effective character: `effectiveCharacter` and `effectiveCharacterState` are synchronous,
 * reactive reads for display. A group, an unpinned chat, and no chat answer the head itself. A
 * pinned chat whose snapshot is loaded and belongs to the head answers a read-only view
 * (`effectiveView`); until then, and when the snapshot is gone, they answer the head and say which
 * state it is. `resolveEffectiveCharacter` is for actions: it awaits the snapshot and reports a
 * gone snapshot as the server does (not listed in the head's `versions`, no record, or a record of
 * another character), never falling back to the head.
 *
 * Every chat-scoped reader imports this module, so its static imports are the stores it reads. The
 * save loop and the alerts, which only the lifecycle calls, the extraction, and the alerting
 * resolver need, are imported when one of those runs.
 */

type CacheEntry =
    | { state: "ready"; epoch: string; revision: string; record: CharacterVersion }
    | { state: "missing"; epoch: string }
    | { state: "failed"; epoch: string; error: unknown };

const entries = new SvelteMap<string, CacheEntry>();
/** The one read in flight per id. */
const pendingReads = new Map<string, Promise<CacheEntry>>();

/**
 * A read that began before a live update of its id, or before a reconnect's listing, must not put
 * its answer into the cache: `changeCount` counts those events, `changedAt` holds the count at an
 * id's last one, and `reconciledAt` the count at the last listing (every id).
 */
let changeCount = 0;
let reconciledAt = 0;
const changedAt = new Map<string, number>();

function stillCurrent(id: string, issuedAt: number): boolean {
    return reconciledAt <= issuedAt && (changedAt.get(id) ?? 0) <= issuedAt;
}

function markChanged(id: string) {
    changeCount += 1;
    changedAt.set(id, changeCount);
}

/** Consecutive failed reads per id, and the timer that drops the failed entry for one more try. */
const failures = new Map<string, number>();
const retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
/** A failed read is dropped for a retry after these delays, then stays until something asks again. */
export const CHARACTER_VERSION_RETRY_DELAYS_MS: readonly number[] = [2_000, 8_000, 30_000];

function clearRetry(id: string) {
    const timer = retryTimers.get(id);
    if (timer !== undefined) {
        clearTimeout(timer);
        retryTimers.delete(id);
    }
}

/** The entry of `id` read under the loaded epoch; tracked when read reactively. */
function entryOf(id: string): CacheEntry | undefined {
    const entry = entries.get(id);
    return entry && entry.epoch === getResourceEpoch() ? entry : undefined;
}

function install(id: string, entry: CacheEntry) {
    clearRetry(id);
    if (entry.state === "failed") {
        const count = (failures.get(id) ?? 0) + 1;
        failures.set(id, count);
        const delay = CHARACTER_VERSION_RETRY_DELAYS_MS[count - 1];
        if (delay !== undefined) {
            retryTimers.set(
                id,
                setTimeout(() => {
                    retryTimers.delete(id);
                    // Readers that still watch the id run again and start the next read.
                    if (untrack(() => entries.get(id)) === entry) entries.delete(id);
                }, delay),
            );
        }
    } else {
        failures.delete(id);
    }
    entries.set(id, entry);
}

/** The values of a snapshot's asset lists, frozen and handed out as they are (`cardValue`). */
const frozenLists = new WeakSet<object>();

/**
 * Whether `value` is an asset list of a loaded version snapshot: deeply frozen, so an index built
 * over it stays valid for as long as the list is reachable.
 */
export function isVersionSnapshotList(value: unknown): boolean {
    return typeof value === "object" && value !== null && frozenLists.has(value);
}

const isPrimitive = (value: unknown) => value === null || typeof value !== "object";

/** A list of tuples or flat records of primitives: the shape of a character's asset lists. */
function isFlatList(value: unknown): value is unknown[] {
    return (
        Array.isArray(value) &&
        value.every((entry) =>
            Array.isArray(entry)
                ? entry.every(isPrimitive)
                : isPlainObject(entry) && Object.values(entry).every(isPrimitive),
        )
    );
}

/** The asset lists a head record hands out frozen and unwrapped; a snapshot's are handed out the same way. */
const FROZEN_LIST_FIELDS = ["additionalAssets", "emotionImages", "ccAssets"] as const;

function prepareRecord(data: Record<string, unknown>): CharacterVersion {
    const card = data.card;
    if (isPlainObject(card)) {
        for (const field of FROZEN_LIST_FIELDS) {
            const list = card[field];
            if (isFlatList(list)) {
                for (const entry of list) Object.freeze(entry);
                frozenLists.add(Object.freeze(list));
            }
        }
    }
    return data as unknown as CharacterVersion;
}

/** Bound each snapshot or head read before its answer can reach the cache, even if it ignores abort. */
async function readVersionRef(
    kind: typeof RESOURCE_KIND.characterVersions | typeof RESOURCE_KIND.characters,
    id: string,
) {
    const answer = await readWithDeadline(30_000, "Character version read timed out", (signal) =>
        readRefs([{ kind, id }], { signal }),
    );
    return answer.items.find((item) => item.kind === kind && item.id === id);
}

async function readEntry(id: string): Promise<CacheEntry> {
    for (let attempt = 0; ; attempt += 1) {
        const issuedAt = changeCount;
        // The loaded epoch the read is issued under (a read of another epoch throws): the entry
        // counts as loaded while that is still the loaded one.
        const epoch = getResourceEpoch();
        let entry: CacheEntry;
        try {
            const item = await readVersionRef(RESOURCE_KIND.characterVersions, id);
            entry =
                item && typeof item.revision === "string" && isPlainObject(item.data)
                    ? { state: "ready", epoch, revision: item.revision, record: prepareRecord(item.data) }
                    : { state: "missing", epoch };
        } catch (error) {
            entry = { state: "failed", epoch, error };
        }
        const current = stillCurrent(id, issuedAt);
        // A live update landed during the read: its answer may be the older record. Read again.
        if (!current && attempt < 2) {
            continue;
        }
        if (current) {
            install(id, entry);
        }
        return entry;
    }
}

function startRead(id: string): Promise<CacheEntry> {
    let read = pendingReads.get(id);
    if (!read) {
        read = readEntry(id).finally(() => {
            if (pendingReads.get(id) === read) pendingReads.delete(id);
        });
        pendingReads.set(id, read);
    }
    return read;
}

/**
 * Starts the read of an id a display reader found not loaded. Deferred to a microtask: the reader
 * can be a `$derived`, which must not write state, and the read's first step may.
 */
function requestRead(id: string) {
    if (pendingReads.has(id)) {
        return;
    }
    queueMicrotask(() => {
        if (untrack(() => entryOf(id)) === undefined) {
            void startRead(id);
        }
    });
}

/**
 * The snapshot record `id`, read from the server unless the cache holds it: the record, null when
 * the server has none, or a rejection when the read failed (a failed entry is read again). The
 * record is shared and read-only by contract; it may belong to any character.
 */
export async function loadCharacterVersion(id: string): Promise<CharacterVersion | null> {
    let entry = untrack(() => entryOf(id));
    if (!entry || entry.state === "failed") {
        if (entry && !pendingReads.has(id)) {
            clearRetry(id);
            entries.delete(id);
        }
        entry = await startRead(id);
    }
    if (entry.state === "failed") {
        throw entry.error instanceof Error ? entry.error : new Error(String(entry.error));
    }
    return entry.state === "ready" ? entry.record : null;
}

/**
 * A live update: snapshot `id` is at `revision` on the server now (null: deleted). A cached record
 * of that revision or newer stays; anything else is dropped, so reactive readers read it again, and
 * a deletion is held as missing. A read in flight does not fill the cache with its older answer,
 * also when nothing is cached.
 */
export function noteRemoteCharacterVersion(id: string, revision: string | null) {
    const entry = untrack(() => entries.get(id));
    if (
        revision !== null &&
        entry?.state === "ready" &&
        entry.epoch === getResourceEpoch() &&
        (compareRevision(entry.revision, revision) ?? -1) >= 0
    ) {
        return;
    }
    markChanged(id);
    clearRetry(id);
    failures.delete(id);
    if (revision === null) {
        entries.set(id, { state: "missing", epoch: getResourceEpoch() });
    } else if (entry) {
        entries.delete(id);
    }
}

/**
 * After a reconnect: every snapshot the server lists with its revision. A cached record stays only
 * at its listed revision; one no longer listed was deleted and is held as missing; a missing entry
 * that is listed now and every failed entry are dropped for a new read. Reads in flight do not fill
 * the cache.
 */
export function reconcileCharacterVersions(listed: ReadonlyMap<string, string>) {
    changeCount += 1;
    reconciledAt = changeCount;
    const epoch = getResourceEpoch();
    for (const [id, entry] of untrack(() => [...entries])) {
        const revision = listed.get(id);
        clearRetry(id);
        failures.delete(id);
        if (entry.state === "ready" && entry.epoch === epoch) {
            if (revision === undefined) {
                entries.set(id, { state: "missing", epoch });
            } else if (revision !== entry.revision) {
                entries.delete(id);
            }
        } else if (entry.state === "missing" && entry.epoch === epoch) {
            if (revision !== undefined) entries.delete(id);
        } else {
            entries.delete(id);
        }
    }
}

/** Drops every cached snapshot and pending retry (a test's reset; reads in flight fill nothing). */
export function resetCharacterVersions() {
    changeCount += 1;
    reconciledAt = changeCount;
    for (const id of [...retryTimers.keys()]) clearRetry(id);
    failures.clear();
    changedAt.clear();
    entries.clear();
}

const cardFields: ReadonlySet<PropertyKey> = new Set(CARD_SNAPSHOT_FIELDS);

/**
 * Whether a patch of a character with these top-level fields changes its card. A tool that acts for
 * a pinned chat may not write the card of that chat's owner (the server's `patchesCard`): the chat
 * reads its snapshot's card, and the owner's current card is what its other chats use.
 */
export function patchesCharacterCard(fields: Iterable<string>): boolean {
    for (const field of fields) {
        if (cardFields.has(field)) {
            return true;
        }
    }
    return false;
}

function refuseWrite(): never {
    throw new TypeError(
        "This character is the read-only view of a chat pinned to a character version; write the character through its record",
    );
}

const readOnlyValues = new WeakMap<object, object>();

/**
 * A snapshot's value as a reader gets it: a primitive as it is, a frozen asset list as it is, and
 * any other object behind a read-only proxy (one per object, so identity is stable) whose nested
 * objects are read the same way. A write, definition, or deletion through it throws.
 */
function cardValue<T>(value: T): T {
    if (typeof value !== "object" || value === null || Object.isFrozen(value)) {
        return value;
    }
    let proxy = readOnlyValues.get(value);
    if (!proxy) {
        proxy = new Proxy(value, {
            get: (target, prop, receiver) => cardValue(Reflect.get(target, prop, receiver)),
            set: refuseWrite,
            defineProperty: refuseWrite,
            deleteProperty: refuseWrite,
            setPrototypeOf: refuseWrite,
            preventExtensions: refuseWrite,
        });
        readOnlyValues.set(value, proxy);
    }
    return proxy as T;
}

const effectiveViews = new WeakMap<object, WeakMap<object, object>>();

/**
 * The effective character of a pinned chat as one stable object per (head record, snapshot record):
 * what `overlayCharacterVersion(head, record.card)` holds, read live. A card field is the
 * snapshot's (`cardValue`), and one the snapshot lacks is absent: `undefined`, not `in`, not an own
 * key. Every other field, the chat facade (`chats`, `chatPage`) included, is read from `head` at
 * each access, so head-local settings follow the record and stay reactive. Own keys come in the
 * overlay's order, so spreads, `Object.keys`, `JSON.stringify`, and `$state.snapshot` give the
 * overlay. Read-only: a write, definition, or deletion throws; write the head by its id.
 *
 * Not a copy on purpose: a head record's wrapper keeps its identity while its contents are replaced,
 * so a copy cached per wrapper would keep stale head-local values.
 */
export function effectiveView<T extends object>(head: T, record: CharacterVersion): T {
    let perHead = effectiveViews.get(head);
    if (!perHead) {
        perHead = new WeakMap();
        effectiveViews.set(head, perHead);
    }
    const cached = perHead.get(record);
    if (cached) {
        return cached as T;
    }
    const card = record.card as Record<PropertyKey, unknown>;
    const inCard = (prop: PropertyKey) => Object.hasOwn(card, prop) && card[prop] !== undefined;
    // A symbol is never the view's: a head record answers Svelte's state symbol from its own
    // `$state` data, and passing that on would make the view look like the head's state.
    const view = new Proxy({} as T, {
        get: (_target, prop) =>
            typeof prop === "symbol"
                ? undefined
                : cardFields.has(prop)
                  ? cardValue(card[prop])
                  : Reflect.get(head, prop),
        has: (_target, prop) =>
            typeof prop === "symbol" ? false : cardFields.has(prop) ? inCard(prop) : Reflect.has(head, prop),
        ownKeys: () => {
            const keys: string[] = [];
            const seen = new Set<string>();
            for (const key of Reflect.ownKeys(head)) {
                if (typeof key === "string" && (!cardFields.has(key) || inCard(key))) {
                    keys.push(key);
                    seen.add(key);
                }
            }
            for (const field of CARD_SNAPSHOT_FIELDS) {
                if (!seen.has(field) && inCard(field)) keys.push(field);
            }
            return keys;
        },
        getOwnPropertyDescriptor: (_target, prop) => {
            if (typeof prop === "symbol") {
                return undefined;
            }
            if (cardFields.has(prop)) {
                return inCard(prop)
                    ? { value: cardValue(card[prop]), enumerable: true, configurable: true, writable: false }
                    : undefined;
            }
            const own = Reflect.getOwnPropertyDescriptor(head, prop);
            return own
                ? { value: Reflect.get(head, prop), enumerable: own.enumerable, configurable: true, writable: false }
                : undefined;
        },
        set: refuseWrite,
        defineProperty: refuseWrite,
        deleteProperty: refuseWrite,
        setPrototypeOf: refuseWrite,
        preventExtensions: refuseWrite,
    });
    perHead.set(record, view);
    return view;
}

/** The snapshot a chat names, loaded or as its summary; undefined while it follows its owner's card. Reactive. */
export function chatVersionPin(ref: ChatRef): string | undefined {
    return chatCharacterVersionId(ref);
}

/**
 * Whether chat `ref` follows its owner's head card (the owner exists and either is a group or the
 * chat is unpinned). Synchronous and read-free: never starts a snapshot read.
 */
export function chatFollowsHead(ref: ChatRef): boolean {
    const head = headOf(ref.chaId);
    return !!head && (head.type === "group" || chatVersionPin(ref) === undefined);
}

function headOf(chaId: string): AnyClientCharacter | undefined {
    const index = characterIndex(chaId);
    return index === -1 ? undefined : characterList()[index];
}

function listsVersion(head: AnyClientCharacter, versionId: string): boolean {
    const versions = (head as { versions?: unknown }).versions;
    return Array.isArray(versions) && versions.some((version: { id?: unknown }) => version?.id === versionId);
}

/** Whether a loaded record is `head`'s snapshot, as the server's resolver checks it. */
function belongsTo(record: CharacterVersion, head: AnyClientCharacter): boolean {
    return record.characterId === head.chaId && typeof record.card === "object" && record.card !== null;
}

/**
 * What a chat's character is now, for display:
 * - `none`: the owner is not in the character list.
 * - `head`: the chat follows its owner's card (unpinned, not a member, or a group's chat).
 * - `ready`: pinned, and `character` is the effective view.
 * - `loading`: pinned to a snapshot that is being read; `character` is the head until it arrives.
 * - `missing`: pinned to a snapshot that is gone (not listed by the owner, no record, or another
 *   character's record); `character` is the head.
 * - `failed`: the snapshot's read did not answer; `character` is the head.
 * `versionId` is the pin. In every state but `ready` and `head`, `character` is a display fallback:
 * an action awaits `resolveEffectiveCharacter` instead.
 */
export type EffectiveCharacterState =
    | { state: "none"; character?: undefined; versionId?: undefined }
    | { state: "head"; character: AnyClientCharacter; versionId?: undefined }
    | { state: "ready" | "loading" | "missing" | "failed"; character: AnyClientCharacter; versionId: string };

function stateOf(head: AnyClientCharacter | undefined, ref: ChatRef | null): EffectiveCharacterState {
    if (!head) {
        return { state: "none" };
    }
    const versionId = ref && head.type !== "group" ? chatVersionPin(ref) : undefined;
    if (versionId === undefined) {
        return { state: "head", character: head };
    }
    if (!listsVersion(head, versionId)) {
        return { state: "missing", character: head, versionId };
    }
    const entry = entryOf(versionId);
    if (!entry) {
        requestRead(versionId);
        return { state: "loading", character: head, versionId };
    }
    if (entry.state === "failed") {
        return { state: "failed", character: head, versionId };
    }
    if (entry.state === "missing" || !belongsTo(entry.record, head)) {
        return { state: "missing", character: head, versionId };
    }
    return { state: "ready", character: effectiveView(head, entry.record), versionId };
}

/**
 * The state of the character of chat `ref` (default: the selected character's selected chat; with
 * no chat selected, the selected character as `head`). Synchronous and reactive; starts the
 * snapshot's read when it is not loaded.
 */
export function effectiveCharacterState(ref?: ChatRef | null): EffectiveCharacterState {
    if (ref === undefined) {
        // At home there is no character, and nothing else of this module's imports is read (see the import).
        if (selection.characterId === null) {
            return { state: "none" };
        }
        return {
            state: selectedStateName,
            character: selectedStateCharacter,
            versionId: selectedStateVersion,
        } as EffectiveCharacterState;
    }
    return ref === null ? { state: "none" } : stateOf(headOf(ref.chaId), ref);
}

/**
 * The selected chat's state, memoized by its parts. The screen's readers (every row's parse, the
 * asset maps, the chat screen) read the default chat's character on each run; computed in place,
 * each would depend on the held chat object and run again whenever that chat is installed anew (an
 * acknowledgement, a remote append). Reading the parts, they run again only when the character
 * object, the state, or the pin changes.
 */
const selectedState = $derived.by((): EffectiveCharacterState => {
    const current = currentChatRef();
    return stateOf(current ? headOf(current.chaId) : selectedCharacter(), current);
});
const selectedStateName = $derived(selectedState.state);
const selectedStateCharacter = $derived(selectedState.character);
const selectedStateVersion = $derived(selectedState.versionId);

/**
 * The character chat `ref` shows (default: the selected character's selected chat): the head, or
 * the read-only effective view of a pinned chat once its snapshot is loaded. While the snapshot
 * loads, and when it is gone or unreadable, this is the head: a display fallback
 * (`effectiveCharacterState` tells the states apart). Synchronous and reactive.
 */
export function effectiveCharacter(ref?: ChatRef | null): AnyClientCharacter | undefined {
    return effectiveCharacterState(ref).character;
}

/**
 * The character of chat `ref` (default: the selected character's selected chat) only when it is
 * certain: the head of a chat that follows it, or the loaded view of a pinned chat. Undefined while
 * a pinned chat's snapshot loads, is gone, or cannot be read: for a reader that must not put the
 * head's card in the snapshot's place (a greeting compared with stored hashes, a translation's
 * note). Synchronous and reactive; starts the snapshot's read when it is not loaded.
 */
export function settledEffectiveCharacter(ref?: ChatRef | null): AnyClientCharacter | undefined {
    const state = effectiveCharacterState(ref);
    return state.state === "head" || state.state === "ready" ? state.character : undefined;
}

/**
 * An action's character:
 * - `{ character }`: the head (`versionId` undefined) or the effective view of the pinned chat.
 * - `{ missingVersionId }`: the chat is pinned to a snapshot that is gone; never the head.
 * - `{}`: the owner is not in the character list.
 */
export type ResolvedEffectiveCharacter =
    | { character: AnyClientCharacter; versionId?: string; missingVersionId?: undefined }
    | { character?: undefined; versionId?: undefined; missingVersionId: string }
    | { character?: undefined; versionId?: undefined; missingVersionId?: undefined };

/**
 * Whether the stored head of `chaId` lists `versionId`. Asked only when the tab's head does not: a
 * pin can reach the tab (a chat update) before the head record that lists its snapshot does.
 */
async function serverListsVersion(chaId: string, versionId: string): Promise<boolean> {
    const data = (await readVersionRef(RESOURCE_KIND.characters, chaId))?.data;
    const versions = isPlainObject(data) ? data.versions : undefined;
    return Array.isArray(versions) && versions.some((version: { id?: unknown }) => version?.id === versionId);
}

/**
 * The character of chat `ref` for an action, awaited: the server's resolution
 * (`overlayPinnedVersion`) over the tab's head and the snapshot record. Reads the snapshot when it
 * is not loaded (a failed read is tried again) and rejects when that read fails, so a failure is
 * never taken for a gone snapshot. The head and the pin are read again after the reads, and the
 * resolution starts over when either changed, at most three times. When they changed in the last
 * round too, the answer is the cache's for the head and pin of that moment
 * (`resolvedEffectiveCharacterNow`), or a rejection when the new pin's snapshot is not loaded or
 * its read failed: what was read for a replaced head or pin is never the answer, and a snapshot
 * that was not read is never reported gone. A caller that must act on one pin compares `versionId`
 * with `chatVersionPin` in its own synchronous step.
 */
export async function resolveEffectiveCharacter(ref: ChatRef): Promise<ResolvedEffectiveCharacter> {
    for (let round = 0; ; round += 1) {
        const head = untrack(() => headOf(ref.chaId));
        if (!head) {
            return {};
        }
        const versionId = head.type === "group" ? undefined : untrack(() => chatVersionPin(ref));
        if (versionId === undefined) {
            return { character: head };
        }
        const listed = untrack(() => listsVersion(head, versionId)) || (await serverListsVersion(ref.chaId, versionId));
        const record = listed ? await loadCharacterVersion(versionId) : null;
        const now = untrack(() => headOf(ref.chaId));
        if (!Object.is(now, head) || untrack(() => chatVersionPin(ref)) !== versionId) {
            if (round < 3) {
                continue;
            }
            // `record` was read for the replaced head or pin; no further read, so the cache answers.
            const current = resolvedEffectiveCharacterNow(ref);
            if ("unresolved" in current) {
                throw new Error("The chat's character version changed while it was being read");
            }
            return current;
        }
        if (!record || !belongsTo(record, head)) {
            return { missingVersionId: versionId };
        }
        return { character: effectiveView(head, record), versionId };
    }
}

/**
 * The snapshot a chat's pin resolves to in the cache right now, without reading: for a synchronous
 * step that must not await (a send's admission). `unresolved` when the snapshot is not loaded or
 * its read failed: the caller leaves the decision to the server.
 */
export function resolvedEffectiveCharacterNow(
    ref: ChatRef,
): ResolvedEffectiveCharacter | { unresolved: true; character?: undefined; missingVersionId?: undefined } {
    return untrack(() => {
        const head = headOf(ref.chaId);
        if (!head) {
            return {};
        }
        const versionId = head.type === "group" ? undefined : chatVersionPin(ref);
        if (versionId === undefined) {
            return { character: head };
        }
        const entry = entryOf(versionId);
        if (!listsVersion(head, versionId) || !entry || entry.state === "failed") {
            // An unlisted pin may only be ahead of the head record; the awaited resolution asks the server.
            return { unresolved: true as const };
        }
        if (entry.state === "missing" || !belongsTo(entry.record, head)) {
            return { missingVersionId: versionId };
        }
        return { character: effectiveView(head, entry.record), versionId };
    });
}

/**
 * `resolveEffectiveCharacter` without a yield when the cache already answers: the resolution itself
 * for a chat that follows its owner's card or whose snapshot is loaded or known gone, else the
 * awaited resolution's promise. For a caller whose synchronous start other code relies on.
 */
export function resolveEffectiveCharacterSoon(
    ref: ChatRef,
): ResolvedEffectiveCharacter | Promise<ResolvedEffectiveCharacter> {
    const now = resolvedEffectiveCharacterNow(ref);
    return "unresolved" in now ? resolveEffectiveCharacter(ref) : now;
}

/**
 * `resolveEffectiveCharacter` for an action that only needs the character: the character, or null
 * after an alert saying why it cannot run (the pinned snapshot is gone, or its read failed). Null
 * without an alert when the owner is not in the character list.
 */
export async function resolveEffectiveCharacterOrAlert(ref: ChatRef): Promise<AnyClientCharacter | null> {
    let resolved: ResolvedEffectiveCharacter;
    try {
        resolved = await resolveEffectiveCharacter(ref);
    } catch (error) {
        console.error("[CharacterVersions]", error);
        (await import("../alert")).alertError(language.characterVersions.loadFailed);
        return null;
    }
    if (resolved.missingVersionId !== undefined) {
        (await import("../alert")).alertError(language.characterVersions.gone);
        return null;
    }
    return resolved.character ?? null;
}

/**
 * `POST /api/character-versions/merge` through the save loop (`submitCharacterVersionChange`): the
 * card of `sourceChaId` becomes the head of `targetChaId`, whose previous card becomes a snapshot.
 * The request carries both characters' stored revisions after their pending edits were saved.
 * Resolves with the answer or the route's refusal; rejects when the characters changed meanwhile or
 * the request failed. After an answer the target's new record is in the tab; its chats' pins arrive
 * as chat updates.
 */
export async function mergeCharacterVersions(
    request: Omit<CharacterVersionMergeRequest, "targetRevision" | "sourceRevision">,
): Promise<CharacterVersionMergeAnswer | CharacterVersionMergeRefusal> {
    const { submitCharacterVersionChange } = await import("./resourceSync.svelte");
    return submitCharacterVersionChange(
        [request.targetChaId, request.sourceChaId],
        ([targetRevision, sourceRevision], epoch, beforeDispatch) =>
            changeCharacterVersions("merge", { ...request, targetRevision, sourceRevision }, epoch, {
                beforeDispatch,
            }),
    );
}

/**
 * `POST /api/character-versions/activate`: snapshot `versionId` becomes the head card of
 * `characterId`, and the replaced head becomes a new snapshot. Same contract as
 * `mergeCharacterVersions`.
 */
export async function activateCharacterVersion(
    request: Omit<CharacterVersionActivateRequest, "revision">,
): Promise<CharacterVersionActivateAnswer | CharacterVersionActivateRefusal> {
    const { submitCharacterVersionChange } = await import("./resourceSync.svelte");
    return submitCharacterVersionChange([request.characterId], ([revision], epoch, beforeDispatch) =>
        changeCharacterVersions("activate", { ...request, revision }, epoch, { beforeDispatch }),
    );
}

/**
 * `POST /api/character-versions/delete`: removes snapshot `versionId` from `characterId` unless a
 * chat still names it. Same contract as `mergeCharacterVersions`. The deleted snapshot is held as
 * missing at once.
 */
export async function deleteCharacterVersion(
    request: Omit<CharacterVersionDeleteRequest, "revision">,
): Promise<CharacterVersionDeleteAnswer | CharacterVersionDeleteRefusal> {
    const { submitCharacterVersionChange } = await import("./resourceSync.svelte");
    const answer = await submitCharacterVersionChange([request.characterId], ([revision], epoch, beforeDispatch) =>
        changeCharacterVersions("delete", { ...request, revision }, epoch, { beforeDispatch }),
    );
    if (!("error" in answer)) {
        noteRemoteCharacterVersion(request.versionId, null);
    }
    return answer;
}

/**
 * Clones snapshot `versionId` of character `chaId` as a new standalone character and selects it
 * if the user has stayed on the same character and chat. It holds the snapshot's card only: none
 * of the source's own settings (speech, memory, folders, trash state), no `versions`, and no chats,
 * so it gets the first chat and the creation steps of any new character (`prepareNewCharacter`).
 * The source character and the snapshot stay unchanged. Returns the new `chaId`, or null with nothing
 * added when the snapshot is gone (not listed by the character, no record, or another character's).
 * A failed read or insertion rejects. After insertion the clone is already in the list, so a
 * failed or late save confirmation warns the user and returns the id.
 */
export async function extractVersionAsCharacter(chaId: string, versionId: string): Promise<string | null> {
    const { characterId, chatOpen } = selection;
    const chatId = currentChatRef()?.chatId;
    const [record, { beginMutationScope, flushResources }, { waitForResourceFlush }, { alertError }] =
        await Promise.all([
            loadCharacterVersion(versionId),
            import("./resourceSync.svelte"),
            import("./resourceFlushWait"),
            import("../alert"),
        ]);
    const head = untrack(() => headOf(chaId));
    if (
        !record ||
        !head ||
        head.type === "group" ||
        !untrack(() => listsVersion(head, versionId)) ||
        !belongsTo(record, head)
    ) {
        return null;
    }
    const card: Record<string, unknown> = {};
    for (const field of CARD_SNAPSHOT_FIELDS) {
        const value = (record.card as Record<string, unknown>)[field];
        if (value !== undefined) {
            card[field] = structuredClone(value);
        }
    }
    const scope = beginMutationScope();
    const created = addCharacter({
        ...card,
        chaId: v4(),
        type: "character",
        name: `${typeof card.name === "string" ? card.name : ""} (${record.label})`,
        imported: true,
        notes: "",
        chatFolders: [],
    });
    const belongsToClone = (key: string) =>
        key === `characters/${created}` || key === `chats/${created}` || key.startsWith(`chats/${created}/`);
    let confirmed = false;
    try {
        const { discarded, refused } = await waitForResourceFlush(flushResources({ scope }));
        confirmed = !discarded.some(belongsToClone) && !refused.some(belongsToClone);
    } catch {
        // The shared save can still finish after this wait ends.
    }
    const clone = headOf(created);
    if (
        clone?.type === "character" &&
        !clone.trashTime &&
        selection.characterId === characterId &&
        selection.chatOpen === chatOpen &&
        currentChatRef()?.chatId === chatId
    ) {
        selectCharacter(created);
    }
    if (!confirmed) alertError(language.characterVersions.cloneUnconfirmed);
    return created;
}
