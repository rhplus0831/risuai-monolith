import {
    DATA_HEALTH_SCAN_PATH,
    DATA_HEALTH_REPAIR_PATH,
    type DataHealthReport,
    type DataHealthRepairRequest,
    type DataHealthRepairResult,
} from "../../../shared/dataHealth.ts";
import { RESOURCE_EPOCH_HEADER } from "../../../shared/resources.ts";
import { authFetch } from "./serverAuth";
import { epochMismatch as noteEpochMismatch, getResourceEpoch, ResourceRequestError } from "./resourceClient";
import { language } from "src/lang";

async function request<T>(
    path: string,
    body?: DataHealthRepairRequest,
    expectedEpoch = getResourceEpoch(),
): Promise<T> {
    let response: Response;
    try {
        response = await authFetch(path, {
            method: "POST",
            cache: "no-store",
            headers: { "content-type": "application/json", [RESOURCE_EPOCH_HEADER]: expectedEpoch },
            ...(body ? { body: JSON.stringify(body) } : {}),
        });
    } catch (error) {
        throw new ResourceRequestError(0, error instanceof Error ? error.message : String(error));
    }
    const result = await response.json().catch(() => null);
    if (response.status === 412) throw noteEpochMismatch(result?.epoch ?? "");
    if (!response.ok || result === null) {
        const message =
            result?.error === "DataHealthScanBusy"
                ? language.storagePage.health.scanBusy
                : result?.error === "DataHealthScanAborted"
                  ? language.storagePage.health.scanAborted
                  : typeof result?.error === "string"
                    ? result.error
                    : `Request failed (${response.status})`;
        throw new ResourceRequestError(response.ok ? 0 : response.status, message, result?.error ?? null);
    }
    const epoch = result.epoch ?? result.report?.epoch;
    if (typeof epoch === "string" && expectedEpoch !== "" && epoch !== expectedEpoch) throw noteEpochMismatch(epoch);
    return result as T;
}

export const scanDataHealth = (): Promise<DataHealthReport> => request(DATA_HEALTH_SCAN_PATH);
export const repairDataHealth = (
    requestBody: DataHealthRepairRequest,
    expectedEpoch = getResourceEpoch(),
): Promise<DataHealthRepairResult> => request(DATA_HEALTH_REPAIR_PATH, requestBody, expectedEpoch);
