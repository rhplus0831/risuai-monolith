import { get, readonly, writable } from "svelte/store";
import { formatBuildId } from "../../../shared/buildInfo.ts";
import { buildInfo } from "../buildInfo";

const clientBuild = formatBuildId(buildInfo);
const notice = writable<{ serverBuild: string; clientBuild: string | null } | null>(null);
let baselineBuild: string | null = null;
let dismissedBuild: string | null = null;

export const serverUpdateNotice = readonly(notice);

export function noteServerBuild(serverBuild: unknown) {
    if (typeof serverBuild !== "string" || serverBuild.length === 0) return;

    if (clientBuild === null) baselineBuild ??= serverBuild;
    if (serverBuild === (clientBuild ?? baselineBuild)) {
        if (clientBuild !== null) dismissedBuild = null;
        notice.set(null);
        return;
    }

    notice.set(serverBuild === dismissedBuild ? null : { serverBuild, clientBuild });
}

export function dismissServerUpdateNotice() {
    const current = get(notice);
    if (current === null) return;
    dismissedBuild = current.serverBuild;
    notice.set(null);
}
