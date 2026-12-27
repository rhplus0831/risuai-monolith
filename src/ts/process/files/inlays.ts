import { ASSET_LEASE_MS } from "../../../../shared/assetLifecycle.ts";
import type { InlayImageFormat, InlayImageQuality } from "../../../../shared/database.ts";
import { v4 } from "uuid";
import { getImageType } from "src/ts/media";
import { language } from "src/lang";
import { getModelInfoForMode, LLMFlags, LLMFormat } from "src/ts/model/modellist";
import { asBuffer } from "../../util";
import { assetMimeType, isPlaylistText, PLAYLIST_HEAD } from "../../../../shared/assetMime.ts";
import {
    compareRevision,
    type InlayResource,
    RESOURCE_KIND,
    type ResourceRecord,
} from "../../../../shared/resources.ts";
import {
    deleteResource,
    getResource,
    putResource,
    ResourceConflictError,
    readKinds,
} from "../../storage/resourceClient";
import { authFetch } from "../../storage/serverAuth";
import { missingAssets, readAsset, writeAsset } from "../../storage/assetClient";
import { settings } from "../../storage/settingsViews.svelte";
import {
    dataUriToUint8Array,
    extractMetadataFromBytes,
    extractStealthMetadataFromPixels,
    hasMetadata,
    injectMetadataIntoImage,
    type ExtractedImageMetadata,
} from "./inlayMetadata";

/**
 * Inlays (media and signatures referenced from chat text as `{{inlay::id}}`, `{{inlayed::id}}`, or
 * `{{inlayeddata::id}}`) live on the server: metadata in the `inlays` resource (id = inlay id), media
 * bytes in the `assets` namespace under a content-hash name, so writing the same bytes twice (Lua
 * `getCharacterImageMain` on every call) stores one file. Blobs are deleted by the server sweep only
 * once unreferenced past the grace period, never here. `writeMedia` checks server presence
 * (`missingAssets`) before uploading and rewrites metadata even on reuse to advance the revision
 * checked by sweep. Browser-local import uses `repairInlayMedia` to restore matching bytes directly
 * under an existing key, leaving metadata unchanged.
 * Unsent composer, send, and journal owners renew claims while referenced. Creation adds only a one-lease
 * provisional window; metadata writes are never chat-commit proof. Deletion suspends renewal without
 * forgetting owners, so recreation resumes it. Async sources refresh before each half-lease renewal.
 */

/** An inlay's media or signature data together with its name, extension, type, and optional dimensions. */
export type InlayAsset = {
    /** Creation time in milliseconds since the Unix epoch, if recorded. */
    created?: number;
    data: string | Blob;
    /** File extension */
    ext: string;
    height?: number;
    name: string;
    type: "image" | "video" | "audio" | "signature";
    width?: number;
};

const inlayImageExts = ["jpg", "jpeg", "png", "gif", "webp", "avif"];

const inlayAudioExts = ["wav", "mp3", "ogg", "flac"];

const inlayVideoExts = ["webm", "mp4"];

const MAX_INLAY_INPUT_BYTES = 32 * 1024 * 1024;
const MAX_INLAY_PIXELS = 1024 * 1024;
const MAX_INLAY_NAME_LENGTH = 200;
const INLAY_QUALITY_MAP: Record<InlayImageQuality, number> = {
    low: 0.75,
    balanced: 0.85,
    high: 0.92,
};
// NovelAI embeds stealth metadata in alpha LSBs, leaving opaque pixels at 254 or 255.
const STEALTH_ALPHA_MIN = 254;
const MAX_BLOB_CACHE_BYTES = 64 * 1024 * 1024;
/** How long an id is remembered as missing before it is asked for again (another tab may create it). */
const MISSING_ID_TTL_MS = 30_000;
const META_READ_DEADLINE_MS = 10_000;
const CLAIM_RENEWAL_CONCURRENCY = 4;

type Meta = { revision: string; data: InlayResource; claimedAt?: number };
type WriteMeta = { check?: () => void; signal?: AbortSignal };

/**
 * Metadata cache. Metadata is mutable (a same-id rewrite, a deletion), so the cache is only as fresh
 * as this tab's own writes, live inlay updates (`noteRemoteInlay`) and the reconnect listing
 * (`reconcileInlays`); `listInlayAssets` replaces the whole view. A remote record or chat change
 * clears only the missing markers (`clearMissingInlayCache`). Media bytes are content-addressed and
 * have their own cache.
 */
let metaCache = new Map<string, Meta>();
/** Ids known not to exist (→ when to ask again), so a stale marker does not cost a request per render. */
const missingIds = new Map<string, number>();
const pendingMeta = new Map<string, Promise<Meta | null>>();
/** Blobs by asset key, oldest first; bounded by total bytes. */
const blobCache = new Map<string, Blob>();
let blobCacheBytes = 0;
const pendingBlobs = new Map<string, Promise<Blob | null>>();
/** Every public write to one id (preparation, upload, and metadata) runs after the previous one. */
const writeQueues = new Map<string, Promise<unknown>>();

/** Owners replace their references atomically; server presence never erases an owner's intent. */
const claimOwners = new Map<string, Set<string>>();
const claimCounts = new Map<string, number>();
const provisionalClaims = new Map<string, number>();
/** Before the first listing only. Afterward the listing itself records absences. */
const absentClaims = new Set<string>();
let listedClaims: Set<string> | undefined;
type ClaimSource = { read: () => Promise<Iterable<string> | null>; ready: boolean; pending?: Promise<boolean> };
let claimsSeeded = false;
const claimSources = new Map<string, ClaimSource>();
const sourceHandoffs = new Map<string, Set<string>>();
let claimTimer: ReturnType<typeof setTimeout> | undefined;

/** References in queued files and all retained composer text, including failed sends restored as markers. */
export function inlayClaimIds(value: {
    files?: readonly string[];
    input?: string;
    draft?: string;
    translate?: string;
}): Set<string> {
    const ids = new Set(value.files ?? []);
    for (const text of [value.input, value.draft, value.translate]) {
        if (!text) continue;
        // Forward-only suffix searches match the server's marker grammar without quadratic rescans.
        const openings = /{{(?:inlay|inlayed|inlayeddata)::/g;
        const lines = /[\n\r\u2028\u2029]/g;
        let close = -1;
        let line = -1;
        while (openings.exec(text)) {
            const start = openings.lastIndex;
            if (close < start + 1) close = text.indexOf("}}", start + 1);
            if (close < 0) break;
            if (line < start) {
                lines.lastIndex = start;
                line = lines.exec(text)?.index ?? text.length;
            }
            if (line < close) continue;
            ids.add(text.slice(start, close));
            openings.lastIndex = close + 2;
        }
    }
    return ids;
}

function claimPresent(id: string) {
    return listedClaims ? listedClaims.has(id) : !absentClaims.has(id);
}
function markClaimPresent(id: string) {
    if (listedClaims) listedClaims.add(id);
    else absentClaims.delete(id);
}
function renewing(id: string) {
    return claimPresent(id) && (claimCounts.has(id) || (provisionalClaims.get(id) ?? 0) > Date.now());
}
function trimProvisionalClaims() {
    const unowned: string[] = [];
    for (const [id, until] of provisionalClaims) {
        if (until <= Date.now()) provisionalClaims.delete(id);
        else if (!claimCounts.has(id)) unowned.push(id);
    }
    for (const id of unowned.slice(0, Math.max(0, unowned.length - 512))) provisionalClaims.delete(id);
}
function dropCreatedClaim(id: string) {
    provisionalClaims.delete(id);
    if (listedClaims) listedClaims.delete(id);
    else absentClaims.add(id);
    scheduleClaims();
}
function renewCreatedInlay(id: string) {
    markClaimPresent(id);
    provisionalClaims.delete(id);
    provisionalClaims.set(id, Date.now() + ASSET_LEASE_MS);
    trimProvisionalClaims();
    scheduleClaims();
}

/** The owner now needs exactly these ids. A first owner claims promptly, even with warm metadata. */
export function holdInlayClaims(owner: string, ids: Iterable<string>): void {
    const next = new Set(ids);
    const previous = claimOwners.get(owner) ?? new Set<string>();
    const newlyNeeded = [...next].filter((id) => !renewing(id));
    sourceHandoffs.delete(owner);
    for (const id of next) if (!previous.has(id)) claimCounts.set(id, (claimCounts.get(id) ?? 0) + 1);
    for (const id of previous) {
        if (next.has(id)) continue;
        const count = claimCounts.get(id)! - 1;
        if (count) claimCounts.set(id, count);
        else claimCounts.delete(id);
    }
    if (next.size) claimOwners.set(owner, next);
    else claimOwners.delete(owner);
    trimProvisionalClaims();
    void renewClaims(newlyNeeded, true);
    scheduleClaims();
}

/**
 * Ends only this owner. Unproven mirror-only sends get one lease of grace; journal handoffs wait
 * for a successful source poll so the destination acquires its references before this owner ends.
 */
export function releaseInlayClaims(
    owner: string,
    options: { provisional?: boolean; afterSources?: boolean } = {},
): void {
    const ids = claimOwners.get(owner);
    if (!ids) return;
    if (options.afterSources) {
        sourceHandoffs.set(owner, ids);
        void Promise.resolve().then(pollClaimSources);
        return;
    }
    if (options.provisional)
        for (const id of ids) {
            if (claimPresent(id)) renewCreatedInlay(id);
        }
    holdInlayClaims(owner, []);
}

/** A failed/null read preserves the previous list. The returned refresh also supports journal handoffs. */
export function setInlayClaimSource(
    name: string,
    read: () => Promise<Iterable<string> | null>,
    options: { afterSeed?: boolean } = {},
): () => Promise<boolean> {
    const source: ClaimSource = { read, ready: !options.afterSeed || claimsSeeded };
    claimSources.set(name, source);
    const refresh = () => pollClaimSource(name, source);
    if (source.ready) void refresh();
    scheduleClaims();
    return refresh;
}
async function pollClaimSource(name: string, source: ClaimSource): Promise<boolean> {
    if (!source.ready) return true;
    // Queue a fresh read behind any earlier read, including one begun before a journal write.
    const previous = source.pending;
    const pending = (async () => {
        if (previous) await previous;
        try {
            const ids = await source.read();
            if (ids === null || claimSources.get(name) !== source) return false;
            holdInlayClaims(`source:${name}`, ids);
            return true;
        } catch {
            return false;
        }
    })();
    source.pending = pending;
    try {
        return await pending;
    } finally {
        if (source.pending === pending) source.pending = undefined;
    }
}
async function pollClaimSources() {
    const handoffs = [...sourceHandoffs];
    const results = await Promise.all([...claimSources].map(([name, source]) => pollClaimSource(name, source)));
    if (results.every(Boolean))
        for (const [owner, ids] of handoffs) {
            if (claimOwners.get(owner) === ids && sourceHandoffs.get(owner) === ids) releaseInlayClaims(owner);
        }
}
async function renewClaims(ids: Iterable<string>, claim = false): Promise<void> {
    const queue = [...new Set(ids)].values();
    await Promise.all(
        Array.from({ length: CLAIM_RENEWAL_CONCURRENCY }, async () => {
            for (const id of queue) {
                if (!renewing(id)) continue;
                try {
                    const lastClaim = metaCache.get(id)?.claimedAt;
                    if (!claim && lastClaim !== undefined && Date.now() - lastClaim < ASSET_LEASE_MS / 2) continue;
                    await getMeta(id, true);
                } catch {
                    /* Retry after transient disconnection at the next renewal. */
                }
            }
        }),
    );
}
function scheduleClaims() {
    trimProvisionalClaims();
    const needed =
        [...claimSources.values()].some((source) => source.ready) ||
        [...claimCounts.keys(), ...provisionalClaims.keys()].some(renewing);
    if (!needed && claimTimer !== undefined) {
        clearTimeout(claimTimer);
        claimTimer = undefined;
    }
    if (claimTimer !== undefined || !needed) return;
    // Polls and metadata responses also call scheduleClaims. Keep this timer registered through
    // the last response so the next tick sees every renewed claim at least half a lease old.
    const timer = setTimeout(async () => {
        try {
            await pollClaimSources();
            trimProvisionalClaims();
            await renewClaims([...claimCounts.keys(), ...provisionalClaims.keys()]);
        } finally {
            if (claimTimer === timer) {
                claimTimer = undefined;
                scheduleClaims();
            }
        }
    }, ASSET_LEASE_MS / 2);
    claimTimer = timer;
    (claimTimer as { unref?: () => void })?.unref?.();
}

/** Seeds the metadata cache from the boot read. */
export function seedInlays(records: readonly ResourceRecord[]) {
    claimsSeeded = true;
    for (const source of claimSources.values()) source.ready = true;
    provisionalClaims.clear();
    absentClaims.clear();
    listedClaims = new Set(records.map((record) => record.id));
    if (claimTimer !== undefined) clearTimeout(claimTimer);
    claimTimer = undefined;
    invalidateMetaReads();
    const previous = clearMetaCaches();
    for (const record of records) {
        metaCache.set(record.id, listedMeta(record, previous));
    }
    void pollClaimSources();
    scheduleClaims();
}

/**
 * Live updates invalidate cached metadata; a metadata read that began before an
 * invalidation must not put an older copy back. `changeCount` counts invalidations; `changedAt` holds
 * the count at an id's last invalidation, `reconciledAt` the count at the last reconnect (every id).
 */
let changeCount = 0;
let reconciledAt = 0;
// Only an overlapping metadata read, fallback URL load or listing can need the previous version.
const changedAt = new Map<string, number>();
const loadingUrls = new Map<string, number>();
let pendingListings = 0;

function invalidateMetaReads() {
    reconciledAt = ++changeCount;
    changedAt.clear();
}

function watching(id: string): boolean {
    return pendingListings > 0 || pendingMeta.has(id) || loadingUrls.has(id);
}

/** Whether a read issued at `issuedAt` may still fill the cache for `id`. */
function stillCurrent(id: string, issuedAt: number): boolean {
    return reconciledAt <= issuedAt && (changedAt.get(id) ?? 0) <= issuedAt;
}

/** Records that `id`'s cached metadata changed now (a live update, or this tab's own write or delete). */
function markChanged(id: string) {
    if (watching(id)) changedAt.set(id, ++changeCount);
}

/**
 * Puts a read's answer into the cache when no invalidation or write landed since the read was issued
 * (`issuedAt`) and the cache holds nothing newer. Returns whether it did.
 */
function fillMeta(id: string, meta: Meta, issuedAt: number): boolean {
    if (!stillCurrent(id, issuedAt)) {
        return false;
    }
    const cached = metaCache.get(id);
    if (cached && (compareRevision(cached.revision, meta.revision) ?? 0) > 0) {
        return false;
    }
    metaCache.set(id, meta);
    markClaimPresent(id);
    scheduleClaims();
    if (cached?.data.asset !== meta.data.asset) releaseUnusedMediaUrl(cached?.data.asset);
    return true;
}

/**
 * A live update: another tab or device committed inlay `id` at `revision` (null: deleted). The
 * cached metadata is dropped unless it is that revision or newer; the next read asks the server.
 */
export function noteRemoteInlay(id: string, revision: string | null) {
    if (revision === null) dropCreatedClaim(id);
    else markClaimPresent(id);
    const cached = metaCache.get(id);
    if (revision !== null && cached && (compareRevision(cached.revision, revision) ?? -1) >= 0) {
        return;
    }
    markChanged(id);
    metaCache.delete(id);
    releaseUnusedMediaUrl(cached?.data.asset);
    missingIds.delete(id);
    if (revision !== null && renewing(id)) void getMeta(id, true).catch(() => {});
    scheduleClaims();
}

/**
 * After a reconnect: every inlay the server lists with its revision. Cached metadata older than the
 * listed revision, or of an inlay no longer listed, is dropped, and an id listed now is no longer
 * remembered as missing; reads in flight do not fill the cache.
 */
export function reconcileInlays(listed: ReadonlyMap<string, string>) {
    invalidateMetaReads();
    listedClaims = new Set(listed.keys());
    for (const id of [...provisionalClaims.keys()]) {
        if (!listed.has(id)) provisionalClaims.delete(id);
    }
    absentClaims.clear();
    for (const [id, meta] of [...metaCache]) {
        const revision = listed.get(id);
        if (revision === undefined || (compareRevision(meta.revision, revision) ?? -1) < 0) {
            metaCache.delete(id);
            releaseUnusedMediaUrl(meta.data.asset);
        }
    }
    for (const id of [...missingIds.keys()]) {
        if (listed.has(id)) {
            missingIds.delete(id);
        }
    }
    void renewClaims(claimCounts.keys());
    scheduleClaims();
}

/**
 * Forgets which ids are known missing, so the next read of one asks the server again: a remote record
 * or chat may name an inlay this tab remembered as missing. Metadata, media URLs and reads in flight
 * are kept; inlay records themselves arrive through `noteRemoteInlay` and `reconcileInlays`.
 */
export function clearMissingInlayCache() {
    missingIds.clear();
}

function clearMetaCaches() {
    const previous = metaCache;
    metaCache = new Map();
    missingIds.clear();
    mediaUrlGeneration++;
    clearTimeout(mediaUrlTrimTimer);
    mediaUrlTrimTimer = undefined;
    for (const key of mediaObjectUrls.keys()) dropMediaUrl(key);
    return previous;
}

/** Boot and bulk reads grant no claim. Keep the last targeted read or write time for an unchanged revision. */
function listedMeta(record: ResourceRecord, previous: ReadonlyMap<string, Meta>): Meta {
    const cached = previous.get(record.id);
    return {
        revision: record.revision,
        data: record.data as InlayResource,
        claimedAt: cached?.revision === record.revision ? cached.claimedAt : undefined,
    };
}

function mimeOf(meta: InlayResource): string {
    return meta.type === "signature" ? "application/json" : assetMimeType(meta.ext);
}

async function getMeta(id: string, claim = false): Promise<Meta | null> {
    const cached = metaCache.get(id);
    if (!claim && cached) {
        return cached;
    }
    const missingUntil = missingIds.get(id);
    if (missingUntil !== undefined) {
        if (Date.now() < missingUntil) {
            return null;
        }
        missingIds.delete(id);
    }
    let pending = pendingMeta.get(id);
    if (!pending) {
        const controller = new AbortController();
        let timer: ReturnType<typeof setTimeout>;
        const deadline = new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
                const error = new Error("Inlay metadata read timed out");
                controller.abort(error);
                reject(error);
            }, META_READ_DEADLINE_MS);
        });
        const read = async () => {
            // A live update that lands during the read makes its answer stale: read again.
            for (let attempt = 0; ; attempt += 1) {
                const issuedAt = changeCount;
                const record = await getResource<InlayResource>(RESOURCE_KIND.inlays, id, {
                    signal: controller.signal,
                });
                // A transport that ignores abort must not fill the cache after its deadline.
                controller.signal.throwIfAborted();
                const current = stillCurrent(id, issuedAt);
                if (!current && attempt < 2) {
                    continue;
                }
                if (!record) {
                    if (current) {
                        const oldKey = metaCache.get(id)?.data.asset;
                        metaCache.delete(id);
                        releaseUnusedMediaUrl(oldKey);
                        missingIds.set(id, Date.now() + MISSING_ID_TTL_MS);
                        dropCreatedClaim(id);
                    }
                    return null;
                }
                const meta = { revision: record.revision, data: record.data, claimedAt: Date.now() };
                if (current) {
                    fillMeta(id, meta, issuedAt);
                }
                return meta;
            }
        };
        pending = Promise.race([read(), deadline]).finally(() => {
            clearTimeout(timer);
            if (pendingMeta.get(id) === pending) pendingMeta.delete(id);
            if (!watching(id)) changedAt.delete(id);
        });
        pendingMeta.set(id, pending);
    }
    return pending;
}

function cacheBlob(key: string, blob: Blob) {
    if (blob.size > MAX_BLOB_CACHE_BYTES) {
        return;
    }
    if (blobCache.has(key)) {
        blobCacheBytes -= blobCache.get(key)!.size;
        blobCache.delete(key);
    }
    blobCache.set(key, blob);
    blobCacheBytes += blob.size;
    for (const [oldKey, oldBlob] of blobCache) {
        if (blobCacheBytes <= MAX_BLOB_CACHE_BYTES) {
            break;
        }
        blobCache.delete(oldKey);
        blobCacheBytes -= oldBlob.size;
    }
}

async function getBlob(meta: InlayResource): Promise<Blob | null> {
    const key = meta.asset;
    if (!key) {
        return null;
    }
    const cached = blobCache.get(key);
    if (cached) {
        // Refresh its place in the eviction order.
        blobCache.delete(key);
        blobCache.set(key, cached);
        return cached;
    }
    let pending = pendingBlobs.get(key);
    if (!pending) {
        pending = (async () => {
            try {
                const bytes = await readAsset(key);
                if (!bytes) {
                    return null;
                }
                const blob = new Blob([asBuffer(bytes)], { type: mimeOf(meta) });
                cacheBlob(key, blob);
                return blob;
            } finally {
                pendingBlobs.delete(key);
            }
        })();
        pendingBlobs.set(key, pending);
    }
    return pending;
}

/** `getBlob` for an element, which gets no playlist: a player would request the files it names. */
async function getElementBlob(meta: InlayResource): Promise<Blob | null> {
    const blob = await getBlob(meta);
    return blob && !isPlaylistText(await blob.slice(0, PLAYLIST_HEAD).text()) ? blob : null;
}

function serialize<T>(id: string, task: () => Promise<T>): Promise<T> {
    const previous = writeQueues.get(id) ?? Promise.resolve();
    const run = previous.then(task, task);
    const tail = run.catch(() => {});
    writeQueues.set(id, tail);
    void tail.then(() => {
        if (writeQueues.get(id) === tail) {
            writeQueues.delete(id);
        }
    });
    return run;
}

/**
 * Writes an inlay's metadata. Same-id writes keep today's last-writer-wins semantics: a conflict
 * with another tab re-reads the record once and writes over it, retaining its creation time and `fromBrowser`.
 * Callers hold the id's write queue (`serialize`). `check` throws to stop before each write.
 */
async function putMeta(id: string, data: InlayResource, check?: () => void): Promise<void> {
    const { created: suppliedCreated, ...fields } = data;
    let current = metaCache.get(id);
    let previous = current?.data.asset;
    const knownCreated = current?.data.created;
    for (let attempt = 0; attempt < 2; attempt += 1) {
        check?.();
        const created = current
            ? (current.data.created ?? knownCreated ?? suppliedCreated)
            : (suppliedCreated ?? Date.now());
        if (current?.data.fromBrowser) fields.fromBrowser = true;
        const next = created === undefined ? fields : { ...fields, created };
        try {
            const saved = await putResource(RESOURCE_KIND.inlays, id, next, current?.revision ?? null, {
                beforeDispatch: check,
            });
            markChanged(id);
            const cachedKey = metaCache.get(id)?.data.asset;
            metaCache.set(id, { revision: saved.revision, data: next, claimedAt: Date.now() });
            if (previous !== next.asset) releaseUnusedMediaUrl(previous);
            if (cachedKey !== previous && cachedKey !== next.asset) releaseUnusedMediaUrl(cachedKey);
            renewCreatedInlay(id);
            missingIds.delete(id);
            return;
        } catch (error) {
            if (!(error instanceof ResourceConflictError) || attempt === 1) {
                throw error;
            }
            current = (await getResource<InlayResource>(RESOURCE_KIND.inlays, id)) ?? undefined;
            previous ??= current?.data.asset;
        }
    }
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
    return Buffer.from(await crypto.subtle.digest("SHA-256", asBuffer(bytes))).toString("hex");
}

/** The asset key media bytes are stored under: their content hash and a sanitized extension. */
async function mediaKey(bytes: Uint8Array, ext: string): Promise<string> {
    const safeExt = ext.replace(/[^A-Za-z0-9]/g, "").slice(0, 16) || "bin";
    return `assets/inlay_${await sha256Hex(bytes)}.${safeExt}`;
}

/** Stores media bytes under their content hash; returns the asset key. `write` cancels before upload dispatch. */
async function storeMedia(
    bytes: Uint8Array,
    ext: string,
    meta: Omit<InlayResource, "asset">,
    write?: WriteMeta,
): Promise<string> {
    const key = await mediaKey(bytes, ext);
    write?.signal?.throwIfAborted();
    write?.check?.();
    const requestOptions =
        write?.signal !== undefined || write?.check !== undefined
            ? { signal: write.signal, beforeDispatch: write.check }
            : undefined;
    let upload = true;
    try {
        upload = (await (requestOptions ? missingAssets([key], requestOptions) : missingAssets([key]))).has(key);
    } catch (error) {
        write?.signal?.throwIfAborted();
        write?.check?.();
        if (error instanceof DOMException && error.name === "AbortError") throw error;
        // A failed presence check falls back to uploading.
    }
    write?.signal?.throwIfAborted();
    write?.check?.();
    if (upload) {
        await (requestOptions ? writeAsset(key, bytes, requestOptions) : writeAsset(key, bytes));
    }
    if (upload || !blobCache.has(key)) {
        cacheBlob(key, new Blob([asBuffer(bytes)], { type: mimeOf({ ...meta, asset: key }) }));
    }
    return key;
}

async function writeMedia(
    id: string,
    bytes: Uint8Array,
    meta: Omit<InlayResource, "asset" | "size">,
    write?: WriteMeta,
) {
    write?.signal?.throwIfAborted();
    write?.check?.();
    const asset = await storeMedia(bytes, meta.ext, meta, write);
    const data: InlayResource = { ...meta, asset, size: bytes.byteLength };
    await putMeta(id, data, write?.check);
}

/**
 * A picked or pasted file as a new inlay, by extension: an image is redrawn (`writeInlayImage`), audio
 * and video are stored as given; null for any other extension. `signal` stops the upload.
 */
export async function postInlayAsset(img: { name: string; data: Uint8Array }, signal?: AbortSignal) {
    const extension = img.name.split(".").at(-1)?.toLowerCase();

    if (inlayImageExts.includes(extension)) {
        // Only the draw reads this URL; it is released once the write is done or failed.
        const url = URL.createObjectURL(new Blob([asBuffer(img.data)], { type: `image/${extension}` }));
        try {
            const imgObj = new Image();
            imgObj.src = url;
            return await writeInlayImage(imgObj, {
                name: img.name,
                ext: extension,
                sourceData: img.data,
                signal,
            });
        } finally {
            URL.revokeObjectURL(url);
        }
    }

    if (inlayAudioExts.includes(extension)) {
        const imgid = v4();
        await serialize(imgid, () =>
            writeMedia(imgid, img.data, { name: img.name, ext: extension, type: "audio" }, { signal }),
        );
        return `${imgid}`;
    }

    if (inlayVideoExts.includes(extension)) {
        const imgid = v4();
        await serialize(imgid, () =>
            writeMedia(imgid, img.data, { name: img.name, ext: extension, type: "video" }, { signal }),
        );
        return `${imgid}`;
    }

    return null;
}

/**
 * Draws an image as an inlay using the configured format (PNG by default, or WebP/JPEG with safe
 * fallbacks and optional metadata preservation, at most 1024² pixels). `check`, when given, throws
 * to stop the write: it runs after the wait for the id's queue, after the image loads, before the
 * media and the metadata are written (a server job's callback that was cancelled meanwhile).
 * Rejects, writing nothing, when the image fails to load, loaded with no pixels, or fails to
 * encode; the rejection is the caller's to handle.
 */
export async function writeInlayImage(
    imgObj: HTMLImageElement,
    arg: { name?: string; ext?: string; id?: string; sourceData?: Uint8Array | string } & WriteMeta = {},
) {
    const imgid = arg.id ?? v4();
    return serialize(imgid, () => drawInlayImage(imgObj, imgid, arg));
}

async function drawInlayImage(
    imgObj: HTMLImageElement,
    imgid: string,
    arg: { name?: string; sourceData?: Uint8Array | string } & WriteMeta,
) {
    arg.check?.();
    await new Promise<void>((resolve, reject) => {
        // The write may start after the image finished loading (it waited in the id's queue).
        if (imgObj.complete) {
            if (imgObj.naturalWidth > 0) {
                resolve();
            } else {
                reject(new Error("The inlay image could not be loaded"));
            }
            return;
        }
        imgObj.onerror = () => reject(new Error("The inlay image could not be loaded"));
        imgObj.onload = () => resolve();
    });
    arg.check?.();

    let drawWidth = imgObj.width;
    let drawHeight = imgObj.height;
    let wasResized = false;
    if (drawWidth <= 0 || drawHeight <= 0) {
        throw new Error("The inlay image has no pixels");
    }
    const pixels = drawWidth * drawHeight;
    if (pixels > MAX_INLAY_PIXELS) {
        const scale = Math.sqrt(MAX_INLAY_PIXELS / pixels);
        drawWidth = Math.floor(drawWidth * scale);
        drawHeight = Math.floor(drawHeight * scale);
        wasResized = true;
        if (drawWidth === 0 || drawHeight === 0) {
            throw new Error("The resized inlay image has no pixels");
        }
    }
    const canvas = document.createElement("canvas");
    canvas.width = drawWidth;
    canvas.height = drawHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
        throw new Error("Could not create an inlay image canvas");
    }
    ctx.drawImage(imgObj, 0, 0, drawWidth, drawHeight);

    const rawFormat = settings.memoryTranslateMedia.inlayImageFormat;
    const targetFormat: InlayImageFormat = rawFormat === "webp" || rawFormat === "jpeg" ? rawFormat : "png";
    const rawQuality = settings.memoryTranslateMedia.inlayImageQuality;
    const qualityPreset: InlayImageQuality = rawQuality === "low" || rawQuality === "high" ? rawQuality : "balanced";
    const quality = INLAY_QUALITY_MAP[qualityPreset];
    const preserveMetadata = settings.memoryTranslateMedia.inlayPreserveMetadata === true;

    let metadata: ExtractedImageMetadata | null = null;
    if (preserveMetadata) {
        let sourceBytes: Uint8Array | null = null;
        if (arg.sourceData instanceof Uint8Array) {
            sourceBytes = arg.sourceData;
        } else if (typeof arg.sourceData === "string") {
            sourceBytes = dataUriToUint8Array(arg.sourceData);
        } else if (typeof imgObj.src === "string") {
            sourceBytes = dataUriToUint8Array(imgObj.src);
        }
        if (sourceBytes) {
            metadata = extractMetadataFromBytes(sourceBytes);
        }
    }

    let hasRealTransparency = false;
    let hasStealthLikeAlpha = false;
    const needsPixelInspection = targetFormat !== "png" || (preserveMetadata && !wasResized && !hasMetadata(metadata));

    if (needsPixelInspection && typeof ctx.getImageData === "function" && drawWidth > 0 && drawHeight > 0) {
        try {
            const imageData = ctx.getImageData(0, 0, drawWidth, drawHeight);
            const rgba = imageData.data;
            for (let i = 3; i < rgba.length; i += 4) {
                const a = rgba[i];
                if (a < STEALTH_ALPHA_MIN) {
                    hasRealTransparency = true;
                    break;
                }
                if (a === STEALTH_ALPHA_MIN) {
                    hasStealthLikeAlpha = true;
                }
            }

            if (preserveMetadata && !wasResized && !hasMetadata(metadata) && hasStealthLikeAlpha) {
                const stealth = extractStealthMetadataFromPixels(rgba, drawWidth, drawHeight);
                if (stealth) {
                    metadata = { textChunks: stealth, rawPngChunks: [] };
                }
            }

            // Flatten NovelAI stealth-only alpha (254/255) to opaque 255 before lossy WebP encoding
            // so encoders do not waste an alpha plane or alter dark semi-transparent pixels.
            if (
                targetFormat === "webp" &&
                !hasRealTransparency &&
                hasStealthLikeAlpha &&
                typeof ctx.putImageData === "function"
            ) {
                for (let i = 3; i < rgba.length; i += 4) {
                    rgba[i] = 255;
                }
                ctx.putImageData(imageData, 0, 0);
            }
        } catch {
            // Fall back cleanly if canvas pixel readback is unavailable.
        }
    }

    const toBlob = (mime: string, q?: number) =>
        new Promise<Blob | null>((resolve) => {
            if (q === undefined) {
                canvas.toBlob(resolve, mime);
            } else {
                canvas.toBlob(resolve, mime, q);
            }
        });

    let actualFormat: InlayImageFormat = "png";
    let imageBlob: Blob | null = null;

    if (targetFormat === "webp") {
        const webpBlob = await toBlob("image/webp", quality);
        if (webpBlob && webpBlob.size > 0 && webpBlob.type === "image/webp") {
            imageBlob = webpBlob;
            actualFormat = "webp";
        } else if (!hasRealTransparency) {
            const jpegBlob = await toBlob("image/jpeg", quality);
            if (jpegBlob && jpegBlob.size > 0 && jpegBlob.type === "image/jpeg") {
                imageBlob = jpegBlob;
                actualFormat = "jpeg";
            }
        }
    } else if (targetFormat === "jpeg" && !hasRealTransparency) {
        const jpegBlob = await toBlob("image/jpeg", quality);
        if (jpegBlob && jpegBlob.size > 0 && jpegBlob.type === "image/jpeg") {
            imageBlob = jpegBlob;
            actualFormat = "jpeg";
        }
    }

    if (!imageBlob) {
        imageBlob = await toBlob("image/png");
        actualFormat = "png";
    }
    if (!imageBlob?.size) {
        throw new Error(`Could not encode the inlay image as ${actualFormat.toUpperCase()}`);
    }

    let encodedBytes: Uint8Array = new Uint8Array(await imageBlob.arrayBuffer());
    if (preserveMetadata && hasMetadata(metadata)) {
        try {
            encodedBytes = injectMetadataIntoImage(encodedBytes, actualFormat, metadata, drawWidth, drawHeight);
        } catch {
            // Keep the encoded image even if metadata injection fails.
        }
    }

    await writeMedia(
        imgid,
        encodedBytes,
        {
            name: arg.name ?? imgid,
            ext: actualFormat,
            height: drawHeight,
            width: drawWidth,
            type: "image",
        },
        arg,
    );

    return `${imgid}`;
}

function decodeInlayImageDataUrl(data: string): { bytes: Uint8Array; subtype: string } {
    const header = /^data:image\/(jpeg|jpg|png|gif|webp|avif|bmp);base64,/i.exec(data);
    if (!header) {
        throw new Error("String input must be a base64 raster image data URL");
    }
    const encoded = data.slice(header[0].length);
    const padding = encoded.endsWith("==") ? 2 : encoded.endsWith("=") ? 1 : 0;
    if ((encoded.length / 4) * 3 - padding > MAX_INLAY_INPUT_BYTES) {
        throw new Error("Inlay image data exceeds 32 MiB");
    }
    const body = encoded.slice(0, encoded.length - padding);
    if (
        !body ||
        encoded.length % 4 !== 0 ||
        /[^A-Za-z0-9+/]/.test(body) ||
        (padding === 1 && !/[AEIMQUYcgkosw048]$/.test(body)) ||
        (padding === 2 && !/[AQgw]$/.test(body))
    ) {
        throw new Error("Invalid base64 in inlay image data URL");
    }
    const subtype = header[1].toLowerCase();
    return { bytes: Buffer.from(encoded, "base64"), subtype: subtype === "jpg" ? "jpeg" : subtype };
}

/** Decodes plugin-supplied raster image data and writes it through the normal inlay image path. */
export async function createInlayFromData(data: Uint8Array | string, options?: { name?: string }, meta?: WriteMeta) {
    meta?.check?.();
    const name = options?.name;
    if (name !== undefined && (typeof name !== "string" || name.length > MAX_INLAY_NAME_LENGTH)) {
        throw new Error("Inlay name must be a string of at most 200 UTF-16 code units");
    }
    if (typeof data !== "string" && !(data instanceof Uint8Array)) {
        throw new Error("Inlay image data must be a Uint8Array or a base64 raster image data URL");
    }
    const { bytes, subtype } = typeof data === "string" ? decodeInlayImageDataUrl(data) : { bytes: data };
    if (!bytes.byteLength || bytes.byteLength > MAX_INLAY_INPUT_BYTES) {
        throw new Error("Inlay image data must contain between 1 byte and 32 MiB");
    }
    const imageType = getImageType(bytes);
    if (imageType === "Unknown" || (subtype !== undefined && imageType.toLowerCase() !== subtype)) {
        throw new Error("Inlay image data must match a supported raster image format");
    }
    const url = URL.createObjectURL(new Blob([asBuffer(bytes)], { type: `image/${imageType.toLowerCase()}` }));
    try {
        const image = new Image();
        image.src = url;
        return await writeInlayImage(image, { name, sourceData: bytes, check: meta?.check, signal: meta?.signal });
    } finally {
        URL.revokeObjectURL(url);
    }
}

/** Model signatures with their source format and source identifier, serialized as a metadata-only inlay. */
export type InlaySignature = {
    signatures: {
        type: "function" | "text";
        content: string;
    }[];
    sourceFormat: LLMFormat;
    source: string;
};

/** Stores a reply's model signatures (`InlaySignature`) as a signature inlay: metadata only, no media file. */
export async function saveInlayedSignature(sigid: string, signature: InlaySignature) {
    await serialize(sigid, () =>
        putMeta(sigid, { name: sigid, ext: "json", type: "signature", text: JSON.stringify(signature) }),
    );
    return sigid;
}

function dataUriToBytes(uri: string): Uint8Array {
    const base64 = uri.slice(uri.indexOf(",") + 1);
    return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
}

function blobToBase64(blob: Blob): Promise<string> {
    const reader = new FileReader();
    reader.readAsDataURL(blob);
    return new Promise<string>((resolve, reject) => {
        reader.onloadend = () => {
            resolve(reader.result as string);
        };
        reader.onerror = reject;
    });
}

function toAsset(meta: InlayResource, data: string | Blob): InlayAsset {
    const asset: InlayAsset = { name: meta.name, ext: meta.ext, type: meta.type, data };
    if (meta.created !== undefined) {
        asset.created = meta.created;
    }
    if (meta.width !== undefined) {
        asset.width = meta.width;
    }
    if (meta.height !== undefined) {
        asset.height = meta.height;
    }
    return asset;
}

/**
 * The inlay with its media as a base64 data URI (a signature: its JSON text); null when it or its bytes
 * are missing.
 */
export async function getInlayAsset(id: string): Promise<(InlayAsset & { data: string }) | null> {
    const meta = await getMeta(id);
    if (!meta) {
        return null;
    }
    if (meta.data.type === "signature") {
        return toAsset(meta.data, meta.data.text ?? "") as InlayAsset & { data: string };
    }
    const blob = await getBlob(meta.data);
    if (!blob) {
        return null;
    }
    return toAsset(meta.data, await blobToBase64(blob)) as InlayAsset & { data: string };
}

/**
 * An inlay's media type and asset key, or its signature type without an asset (metadata only, no bytes).
 * Returns null for a missing inlay or media without an asset. Images render through `getFileSrc`; audio
 * and video use direct asset URLs with a capable controlling worker, otherwise `getInlayObjectUrl`.
 */
export async function getInlayMedia(
    id: string,
): Promise<{ type: "image" | "video" | "audio"; asset: string } | { type: "signature" } | null> {
    const meta = await getMeta(id);
    if (!meta) {
        return null;
    }
    if (meta.data.type === "signature") {
        return { type: "signature" };
    }
    if (!meta.data.asset) {
        return null;
    }
    return { type: meta.data.type, asset: meta.data.asset };
}

/** Typed fallback URLs by content-addressed asset key, oldest use first. */
const mediaObjectUrls = new Map<string, { url: string; bytes: number }>();
const MEDIA_URL_LIMIT = 64;
const MEDIA_URL_BYTE_LIMIT = 64 * 1024 * 1024;
let mediaUrlBytes = 0;
let mediaUrlGeneration = 0;
let mediaUrlTrimTimer: ReturnType<typeof setTimeout> | undefined;

function dropMediaUrl(key: string) {
    const entry = mediaObjectUrls.get(key);
    if (!entry) return;
    mediaObjectUrls.delete(key);
    mediaUrlBytes -= entry.bytes;
    URL.revokeObjectURL(entry.url);
}

function releaseUnusedMediaUrl(key: string | undefined) {
    if (!key || !mediaObjectUrls.has(key)) return;
    for (const { data } of metaCache.values()) {
        if (data.asset === key) return;
    }
    dropMediaUrl(key);
}

function reuseMediaUrl(key: string): string | undefined {
    const entry = mediaObjectUrls.get(key);
    if (!entry) return;
    mediaObjectUrls.delete(key);
    mediaObjectUrls.set(key, entry);
    return entry.url;
}

function trimMediaUrls(justRead?: string) {
    for (const key of mediaObjectUrls.keys()) {
        if (mediaObjectUrls.size <= MEDIA_URL_LIMIT && mediaUrlBytes <= MEDIA_URL_BYTE_LIMIT) break;
        if (key !== justRead) dropMediaUrl(key);
    }
}

/** Fallback typed object URL without a capable controlling worker. */
export async function getInlayObjectUrl(id: string): Promise<string | null> {
    const meta = await getMeta(id);
    if (!meta || meta.data.type === "signature" || !meta.data.asset) return null;
    const key = meta.data.asset;
    if (metaCache.get(id)?.data.asset !== key) return null;
    const known = reuseMediaUrl(key);
    if (known) return known;
    const issuedAt = changeCount;
    const generation = mediaUrlGeneration;
    loadingUrls.set(id, (loadingUrls.get(id) ?? 0) + 1);
    let blob: Blob | null;
    try {
        blob = await getElementBlob(meta.data);
        if (
            !blob ||
            generation !== mediaUrlGeneration ||
            !stillCurrent(id, issuedAt) ||
            metaCache.get(id)?.data.asset !== key
        ) {
            return null;
        }
    } finally {
        const remaining = loadingUrls.get(id)! - 1;
        if (remaining) loadingUrls.set(id, remaining);
        else loadingUrls.delete(id);
        if (!watching(id)) changedAt.delete(id);
    }
    const concurrent = reuseMediaUrl(key);
    if (concurrent) return concurrent;
    const url = URL.createObjectURL(blob);
    mediaObjectUrls.set(key, { url, bytes: blob.size });
    mediaUrlBytes += blob.size;
    trimMediaUrls(key);
    // Allow the element to start loading even when the asset alone exceeds the cache budget.
    if (mediaUrlBytes > MEDIA_URL_BYTE_LIMIT && mediaUrlTrimTimer === undefined) {
        mediaUrlTrimTimer = setTimeout(() => {
            mediaUrlTrimTimer = undefined;
            trimMediaUrls();
        }, 100);
    }
    return url;
}

/**
 * `getInlayAsset` with the media as a Blob for a preview (a signature: its JSON text as `application/json`); a playlist
 * is null.
 */
export async function getInlayAssetBlob(id: string): Promise<(InlayAsset & { data: Blob }) | null> {
    const meta = await getMeta(id);
    if (!meta) {
        return null;
    }
    if (meta.data.type === "signature") {
        return toAsset(meta.data, new Blob([meta.data.text ?? ""], { type: "application/json" })) as InlayAsset & {
            data: Blob;
        };
    }
    const blob = await getElementBlob(meta.data);
    if (!blob) {
        return null;
    }
    return toAsset(meta.data, blob) as InlayAsset & { data: Blob };
}

/** Every inlay's metadata (read fresh from the server; no media bytes). The listing replaces the cached view. */
export async function listInlayAssets(): Promise<[id: string, InlayResource][]> {
    const issuedAt = changeCount;
    pendingListings++;
    try {
        const result = await readKinds([RESOURCE_KIND.inlays]);
        const records = result.kinds[RESOURCE_KIND.inlays] ?? [];
        if (reconciledAt <= issuedAt) {
            const previous = clearMetaCaches();
            for (const record of records) {
                // A live update or a write that landed during the read keeps that id's newer state.
                fillMeta(record.id, listedMeta(record, previous), issuedAt);
            }
        }
        return records.map((record) => [record.id, record.data as InlayResource]);
    } finally {
        if (--pendingListings === 0) {
            for (const id of changedAt.keys()) if (!watching(id)) changedAt.delete(id);
        }
    }
}

function toBytes(data: string | Blob): Promise<Uint8Array> | Uint8Array {
    return typeof data === "string"
        ? dataUriToBytes(data)
        : data.arrayBuffer().then((buffer) => new Uint8Array(buffer));
}

/** Stores an inlay given as a Blob or a data URI (or, for a signature, its JSON text). */
export function setInlayAsset(
    id: string,
    img: InlayAsset,
    mark: Pick<InlayResource, "fromBrowser"> = {},
): Promise<void> {
    return serialize(id, () => storeInlayAsset(id, img, mark));
}

async function storeInlayAsset(id: string, img: InlayAsset, mark: Pick<InlayResource, "fromBrowser">) {
    if (img.type === "signature") {
        await putMeta(id, {
            ...mark,
            created: img.created,
            name: img.name,
            ext: img.ext,
            type: "signature",
            text: typeof img.data === "string" ? img.data : await img.data.text(),
        });
        return;
    }
    const bytes = await toBytes(img.data);
    const meta: Omit<InlayResource, "asset" | "size"> = {
        ...mark,
        created: img.created,
        name: img.name,
        ext: img.ext,
        type: img.type,
    };
    if (img.width !== undefined) {
        meta.width = img.width;
    }
    if (img.height !== undefined) {
        meta.height = img.height;
    }
    await writeMedia(id, bytes, meta);
}

/** Deletes metadata only. The server sweep deletes blobs once unreferenced past the grace period, never here. */
export function removeInlayAsset(id: string) {
    return serialize(id, async () => {
        for (let attempt = 0; attempt < 2; attempt += 1) {
            const meta = await getMeta(id);
            if (!meta) return;
            try {
                await deleteResource(RESOURCE_KIND.inlays, id, meta.revision);
                dropCreatedClaim(id);
                markChanged(id);
                metaCache.delete(id);
                releaseUnusedMediaUrl(meta.data.asset);
                missingIds.set(id, Date.now() + MISSING_ID_TTL_MS);
                return;
            } catch (error) {
                if (!(error instanceof ResourceConflictError) || attempt === 1) {
                    throw error;
                }
                metaCache.delete(id);
                releaseUnusedMediaUrl(meta.data.asset);
            }
        }
    });
}

/** Whether the server holds this inlay (and its media file, at the given size). For the local import. */
export async function verifyInlay(id: string, expected: InlayResource): Promise<boolean> {
    metaCache.delete(id);
    missingIds.delete(id);
    const meta = await getMeta(id);
    if (!meta || JSON.stringify(meta.data) !== JSON.stringify(expected)) {
        return false;
    }
    if (!expected.asset) {
        return true;
    }
    const response = await authFetch("/api/read", {
        method: "HEAD",
        headers: { "file-path": Buffer.from(expected.asset, "utf-8").toString("hex") },
    });
    return response.ok && Number(response.headers.get("content-length")) === expected.size;
}

/**
 * Writes the media file of an inlay whose metadata exists on the server without its bytes (a
 * partially restored archive), when the given media is exactly the file that metadata names.
 * Returns whether it matched; the metadata is left as it is either way. For the local import.
 */
export function repairInlayMedia(id: string, img: InlayAsset): Promise<boolean> {
    return serialize(id, async () => {
        if (img.type === "signature") {
            return false;
        }
        metaCache.delete(id);
        missingIds.delete(id);
        const meta = await getMeta(id);
        if (!meta?.data.asset) {
            return false;
        }
        const bytes = await toBytes(img.data);
        if ((await mediaKey(bytes, meta.data.ext)) !== meta.data.asset) {
            return false;
        }
        await writeAsset(meta.data.asset, bytes);
        cacheBlob(meta.data.asset, new Blob([asBuffer(bytes)], { type: mimeOf(meta.data) }));
        return true;
    });
}

/** The metadata an inlay has on the server, or null. */
export async function getInlayMetadata(id: string): Promise<InlayResource | null> {
    return (await getMeta(id))?.data ?? null;
}

/** Whether the current main model advertises image-input support. */
export function supportsInlayImage() {
    return getModelInfoForMode("model").flags.includes(LLMFlags.hasImageInput);
}

/** PNG bytes of `img`: a PNG is returned as given, anything else is redrawn at its own size (no pixel cap). */
export async function reencodeImage(img: Uint8Array) {
    if (getImageType(img) === "PNG") {
        return img;
    }
    const canvas = document.createElement("canvas");
    const imgObj = new Image();
    const url = URL.createObjectURL(new Blob([asBuffer(img)], { type: `image/png` }));
    imgObj.src = url;
    try {
        await imgObj.decode();
    } finally {
        URL.revokeObjectURL(url);
    }
    canvas.width = imgObj.width;
    canvas.height = imgObj.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error(language.pngEncodingFailed);
    ctx.drawImage(imgObj, 0, 0, canvas.width, canvas.height);
    // Over the browser's canvas limit, toDataURL can return "data:," without throwing.
    const png = Buffer.from(canvas.toDataURL("image/png").split(",")[1] ?? "", "base64");
    if (getImageType(png) !== "PNG") throw new Error(language.pngEncodingFailed);
    return png;
}
