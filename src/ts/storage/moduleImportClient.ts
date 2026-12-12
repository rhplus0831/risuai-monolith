import {
    MODULE_IMPORT_PATH,
    MODULE_IMPORT_RESULT_HEADER,
    type ModuleImportResult,
} from "../../../shared/moduleImport.ts";
import { isPlainObject } from "../../../shared/valueKinds.ts";
import { importOverServer, ServerImportAnswerError, type ServerImportOptions } from "./serverImportClient";

/**
 * The client of the server's `.risum` module import (`POST /api/import/module`,
 * `server/src/routes/importModule.ts`), the transport
 * only: `importModuleFile` (`src/ts/process/modules.ts`) owns the import. The request, its answer, and
 * its errors are the shared file import client's (`serverImportClient.ts`): the `File`/`Blob` itself
 * as the body, one request never retried, the NDJSON answer (`ModuleImportLine`) read as it streams.
 * The error classes keep their module-specific names here.
 */

export {
    ServerImportAnswerError as ModuleImportAnswerError,
    ServerImportFailedError as ModuleImportFailedError,
    ServerImportRequestError as ModuleImportRequestError,
} from "./serverImportClient";

export type ModuleImportOptions = ServerImportOptions;

/**
 * Uploads `file` (a `.risum`) and asks for stored keys. Older servers return the filled module.
 * Throws `ModuleImportRequestError` for a non-2xx answer,
 * `ModuleImportFailedError` for a failure line, `ModuleImportAnswerError` for a malformed answer, and
 * a network failure of the request or of the body read as it is (a `TypeError`). Aborting the signal
 * rejects with `ServerImportCancelledError`.
 */
export function importModuleOverServer(file: Blob, options: ModuleImportOptions = {}): Promise<ModuleImportResult> {
    return importOverServer(
        MODULE_IMPORT_PATH,
        {
            body: file,
            contentType: "application/octet-stream",
            headers: { [MODULE_IMPORT_RESULT_HEADER]: "asset-keys" },
        },
        readModuleResult,
        options,
    );
}

function isCount(value: unknown): value is number {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** Accept both result formats without retrying an upload. */
function readModuleResult(line: Record<string, unknown>): ModuleImportResult | null {
    if ("assetKeys" in line) {
        const { assetKeys, assetCount, assetsWritten, assetsSkipped } = line;
        if (
            !Array.isArray(assetKeys) ||
            !assetKeys.every((key) => typeof key === "string") ||
            !isCount(assetCount) ||
            assetKeys.length > assetCount ||
            !isCount(assetsWritten) ||
            !isCount(assetsSkipped) ||
            assetKeys.length !== assetsWritten + assetsSkipped
        ) {
            throw new ServerImportAnswerError("Invalid module asset keys");
        }
        return { assetKeys, assetCount, assetsWritten, assetsSkipped };
    }
    if (!("module" in line)) return null;
    if (!isPlainObject(line.module)) {
        throw new ServerImportAnswerError("The result line holds no module");
    }
    return line as unknown as ModuleImportResult;
}
