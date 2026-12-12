import { MAX_BODY_BYTES } from "../../../../shared/assetBatch.ts";
import { backupImageReferences } from "../../../../shared/backups.ts";
import { RESOURCE_KIND } from "../../../../shared/resources.ts";
import type { UpstreamAssetReference } from "../../../../shared/upstreamBackup.ts";
import type { UpstreamExportReport, UpstreamExportRequest } from "../../../../shared/upstreamExportReport.ts";
import { MAX_ARCHIVE_RECORD_BYTES } from "../archive.ts";
import { createKindRegistry, DEFAULT_RESOURCE_KINDS } from "../kinds.ts";
import { readSnapshotFile } from "../resourceStore.ts";
import { buildUpstreamDatabase } from "./exportDatabase.ts";
import { writeUpstreamDatabase } from "./risuSave.ts";

/**
 * The upstream export's database preparation, free of worker APIs so it also runs in process.
 * Reads the store copy without checkpoint tables (a problem in its memory tables does not stop
 * it: `readSnapshotFile`), projects it with the default resource kinds, encodes it, checks the
 * archive's record-size limit, and writes `databaseFile`. A store with custom resource kinds is not
 * supported by the export. Secret values stay here; only the report and asset references return.
 */

export type UpstreamExportStageInput = {
    savePath: string;
    copyFile: string;
    databaseFile: string;
    request: UpstreamExportRequest;
    /** The exporter's clock (the trash times). */
    now: number;
};

export type UpstreamExportStageResult = {
    report: UpstreamExportReport;
    /** Every referenced asset, in reference order; the route checks the asset inventory. */
    assetKeys: UpstreamAssetReference[];
};

/** Stages the database; the caller owns removal of the copy and the staging folder. */
export async function stageUpstreamExport(input: UpstreamExportStageInput): Promise<UpstreamExportStageResult> {
    // End the snapshot's lifetime before encoding: the projection is the only retained tree.
    const { db, assetKeys, report } = (() => {
        const snapshot = readSnapshotFile(input.copyFile, createKindRegistry(DEFAULT_RESOURCE_KINDS), {
            checkpoints: false,
            retainKind: (kind) => kind.name === RESOURCE_KIND.characters || kind.singleton === true,
        });
        return buildUpstreamDatabase(snapshot.rows, snapshot, { ...input.request, now: input.now });
    })();
    // Older clients use the inline bytes for generation and the asset ID for previews.
    // Read only the three upload slots, within the single-upload limit and under the export hold.
    const encoded = new Map<string, string | null>();
    for (const { key, config, inline } of backupImageReferences(db)) {
        if (config[inline]) continue;
        if (!encoded.has(key)) {
            const { withStorageFile } = await import("../../routes/storage.ts");
            encoded.set(
                key,
                await withStorageFile(input.savePath, key, async (handle, stat) =>
                    stat.size <= MAX_BODY_BYTES ? handle.readFile("base64") : null,
                ),
            );
        }
        const bytes = encoded.get(key);
        if (bytes) config[inline] = bytes;
    }
    await writeUpstreamDatabase(db, input.databaseFile, MAX_ARCHIVE_RECORD_BYTES);
    return { report, assetKeys };
}
