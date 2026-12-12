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
 * Reads only the store copy without checkpoint tables (a problem in its memory tables does not stop
 * it: `readSnapshotFile`), projects it with the default resource kinds, encodes it, checks the
 * archive's record-size limit, and writes `databaseFile`. A store with custom resource kinds is not
 * supported by the export. Secret values stay here; only the report and asset references return.
 */

export type UpstreamExportStageInput = {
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
    await writeUpstreamDatabase(db, input.databaseFile, MAX_ARCHIVE_RECORD_BYTES);
    return { report, assetKeys };
}
