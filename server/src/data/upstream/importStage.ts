import fs from "node:fs/promises";
import path from "node:path";
import { RESOURCE_KIND } from "../../../../shared/resources.ts";
import {
    addUpstreamReportEntry,
    createUpstreamImportReport,
    type UpstreamImportPhase,
    type UpstreamImportReport,
    type UpstreamImportSelection,
} from "../../../../shared/upstreamBackup.ts";
import { contentNameHash } from "../../http/assetVerification.ts";
import { ArchiveRejectedError, copyRecordToFile, readRecord, type StagedAssetVerification } from "../archive.ts";
import { createKindRegistry, DEFAULT_RESOURCE_KINDS } from "../kinds.ts";
import { createResourceStore, type ResourceStore } from "../resourceStore.ts";
import { stageValidatedSnapshot, type StagedFileReport } from "../restore/stageValidatedSnapshot.ts";
import { type ColdRecordResult, readColdEntry, type UpstreamArchivePlan } from "./archive.ts";
import { STAGED_ASSETS_DIR, STAGED_DATABASE_FILE } from "./importContract.ts";
import { convertUpstreamDatabase } from "./importDatabase.ts";
import { decodeUpstreamSave, type UpstreamSave } from "./risuSave.ts";

/**
 * The upstream import's prepare work, the body of the import worker (`importWorker.ts`) and free of
 * any worker API, so it also runs in process. It reads the classified archive (the
 * `planUpstreamArchive` plan, made by the route), decodes the database (`risuSave.ts`), reads the
 * cold-storage payloads, converts (`convertUpstreamDatabase`), writes a build store in the converter's
 * hand-off order, checks it and writes the trusted staged store `resources.sqlite`
 * (`stageValidatedSnapshot`, whose report goes to the route; the commit reads no row), and extracts
 * assets to add or repair into the staging folder. It writes only into `staging`;
 * it never opens the live store. It works with the default resource kinds: a store with custom kinds
 * is not supported by the import.
 */

/** Character creates or chats per transaction while the build store is written. */
const BUILD_BATCH = 200;

export type UpstreamStageInput = {
    /** The spooled `.bin`. */
    archiveFile: string;
    /** The import's own staging folder under `save/.tmp`. */
    staging: string;
    plan: UpstreamArchivePlan;
    /** Cap of the decoded database, including block framing and storage (`RISU_MAX_UPSTREAM_DB_BYTES`). */
    maxDecodedBytes: number;
    /** The `creation_date` of a character without one. */
    now: number;
    /** The live store's `inlays` records (`UpstreamConversionOptions.inlays`). */
    inlays?: readonly { id: string; data: unknown }[];
};

export type UpstreamStageResult = {
    report: UpstreamImportReport;
    selection: UpstreamImportSelection;
    /** The staged store, as the commit must find it. */
    databaseReport: StagedFileReport;
    /** Digests of content-named copies in plan order. */
    assetVerifications: (StagedAssetVerification | null)[];
};

export type UpstreamStageProgress = (phase: UpstreamImportPhase, done: number, total: number) => void;

/**
 * The largest `database.risudat` record read for a decoded cap: gzip adds a header, a trailer, and
 * 5 bytes per stored block of 64 KiB, so a valid record can be a little larger than its decoded
 * MessagePack. Block saves charge framing and the larger of stored and decoded content against
 * the cap, so they fit within the cap plus their 9-byte header. The codec enforces the cap itself;
 * this bound only keeps a crafted record from being read into one huge buffer.
 */
export function maxEncodedDatabaseBytes(maxDecodedBytes: number): number {
    return maxDecodedBytes + Math.ceil(maxDecodedBytes / 1024) + 64 * 1024;
}

/**
 * Runs the prepare work. Throws `UpstreamFormatError` (the database), `ArchiveRejectedError` (a
 * database record over the encoded bound), `ResourceValidationError` (the conversion or the staged
 * file refused), or a file error; the caller removes the staging folder.
 */
export async function stageUpstreamImport(
    input: UpstreamStageInput,
    onProgress: UpstreamStageProgress = () => {},
): Promise<UpstreamStageResult> {
    const { plan, staging } = input;
    const handle = await fs.open(input.archiveFile, "r");
    try {
        onProgress("decode", 0, 1);
        if (plan.database.length > maxEncodedDatabaseBytes(input.maxDecodedBytes)) {
            throw new ArchiveRejectedError(
                `The backup's database (database.risudat) is ${plan.database.length} bytes, over this server's limit`,
            );
        }
        let decoded: UpstreamSave | null = decodeUpstreamSave(await readRecord(handle, plan.database), {
            maxDecodedBytes: input.maxDecodedBytes,
            omitKvValues: true,
        });
        onProgress("decode", 1, 1);

        const cold = new Map<string, ColdRecordResult>();
        onProgress("cold", 0, plan.cold.length);
        for (const [index, entry] of plan.cold.entries()) {
            cold.set(entry.key, await readColdEntry(handle, entry));
            onProgress("cold", index + 1, plan.cold.length);
        }

        onProgress("convert", 0, 1);
        const report = createUpstreamImportReport();
        for (const name of plan.ignoredAssetNames) {
            addUpstreamReportEntry(report.excluded, "asset-name-invalid", name);
        }
        for (const namespace of Object.keys(decoded.kv)) {
            addUpstreamReportEntry(report.excluded, "savekv-namespace", namespace);
        }
        const converted = convertUpstreamDatabase(decoded.database, {
            report,
            cold,
            assetKeys: new Set(plan.assets.map((asset) => asset.key)),
            inlays: input.inlays,
            now: input.now,
        });
        // The decoded database, KV namespaces, and payloads are not needed past the conversion.
        decoded = null;
        cold.clear();
        onProgress("convert", 1, 1);

        const databaseReport = await writeStagedStore(staging, converted, onProgress);

        const assetsDir = path.join(staging, STAGED_ASSETS_DIR);
        await fs.mkdir(assetsDir, { recursive: true });
        const assetVerifications: (StagedAssetVerification | null)[] = [];
        onProgress("assets", 0, plan.assets.length);
        for (const [index, asset] of plan.assets.entries()) {
            const digest = asset.keep
                ? null
                : await copyRecordToFile(
                      handle,
                      asset.record,
                      path.join(assetsDir, String(index)),
                      contentNameHash(asset.key) !== null,
                  );
            assetVerifications.push(digest);
            onProgress("assets", index + 1, plan.assets.length);
        }
        return { report: converted.report, selection: converted.selection, databaseReport, assetVerifications };
    } finally {
        await handle.close().catch(() => {});
    }
}

/**
 * Writes the conversion into a fresh store at `staging/build.sqlite` in the converter's hand-off
 * order (the singletons at their current revision or created, the characters, then the chats in
 * batches in array order), closes it, checks it and writes `staging/resources.sqlite` from it
 * (`stageValidatedSnapshot`), and removes the build. Returns the staged file's report.
 */
async function writeStagedStore(
    staging: string,
    converted: ReturnType<typeof convertUpstreamDatabase>,
    onProgress: UpstreamStageProgress,
): Promise<StagedFileReport> {
    const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
    const buildFile = path.join(staging, "build.sqlite");
    const stagedFile = path.join(staging, STAGED_DATABASE_FILE);
    let store: ResourceStore | null = null;
    try {
        // This scratch database is discarded even on success. Only the validated copy is installed.
        store = createResourceStore({ file: buildFile, kinds, synchronous: "normal" });
        const { get, put } = store;
        const { characters, chats } = converted;
        onProgress("write", 0, chats.length);
        store.transaction(() => {
            for (const resource of converted.resources) {
                const kind = kinds.get(resource.kind);
                if (!kind) {
                    throw new Error(`The converter returned an unknown kind: ${resource.kind}`);
                }
                put(kind, resource.id, resource.data, get(kind, resource.id)?.revision ?? null);
            }
        });
        const characterKind = kinds.get(RESOURCE_KIND.characters)!;
        for (let start = 0; start < characters.length; start += BUILD_BATCH) {
            store.transaction(() => {
                for (const character of characters.slice(start, start + BUILD_BATCH)) {
                    put(characterKind, character.id, character.data, null);
                }
            });
        }
        for (let start = 0; start < chats.length; start += BUILD_BATCH) {
            const batch = chats.slice(start, start + BUILD_BATCH);
            store.applyChanges({ chats: batch });
            onProgress("write", start + batch.length, chats.length);
        }
        store.close();
        return await stageValidatedSnapshot(buildFile, stagedFile, kinds, (done, total) =>
            onProgress("validate", done, total),
        );
    } finally {
        store?.close();
        for (const suffix of ["", "-wal", "-shm", "-journal"]) {
            await fs.rm(buildFile + suffix, { force: true }).catch(() => {});
        }
    }
}
