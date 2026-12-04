import { get, readonly, writable } from "svelte/store";
import { formatBuildId } from "../../../shared/buildInfo.ts";
import { buildInfo } from "../buildInfo";

const clientBuild = formatBuildId(buildInfo);
const notice = writable<{ serverBuild: string; clientBuild: string | null } | null>(null);
let baselineBuild: string | null = null;
let dismissedBuild: string | null = null;

export const serverUpdateNotice = readonly(notice);

export function noteServerBuild(serverBuild: unknown, clientBuildOverride = clientBuild) {
    if (typeof serverBuild !== "string" || serverBuild.length === 0) return;

    if (clientBuildOverride === null) baselineBuild ??= serverBuild;
    if (serverBuild === (clientBuildOverride ?? baselineBuild)) {
        if (clientBuildOverride !== null) dismissedBuild = null;
        notice.set(null);
        return;
    }

    notice.set(serverBuild === dismissedBuild ? null : { serverBuild, clientBuild: clientBuildOverride });
}

export function dismissServerUpdateNotice() {
    const current = get(notice);
    if (current === null) return;
    dismissedBuild = current.serverBuild;
    notice.set(null);
}

export function resetServerUpdateNotice() {
    baselineBuild = null;
    dismissedBuild = null;
    notice.set(null);
}
