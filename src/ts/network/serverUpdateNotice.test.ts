import { get } from "svelte/store";
import { afterEach, expect, it, vi } from "vitest";
import type { BuildInfo } from "../../../shared/buildInfo.ts";

const clientBuild = "123456789";
function freshNotice(commit: string | null) {
    vi.resetModules();
    vi.stubGlobal("__RISU_BUILD__", { commit, date: null, dirty: false } satisfies BuildInfo);
    return import("./serverUpdateNotice");
}

afterEach(() => {
    vi.unstubAllGlobals();
});

it("shows a different build and clears the notice when the client and server match", async () => {
    const { noteServerBuild, serverUpdateNotice } = await freshNotice(clientBuild);
    noteServerBuild("build-2");
    expect(get(serverUpdateNotice)).toEqual({ serverBuild: "build-2", clientBuild });

    noteServerBuild(clientBuild);
    expect(get(serverUpdateNotice)).toBeNull();
});

it("uses the first hello as a silent baseline when the client build is unknown", async () => {
    const { noteServerBuild, serverUpdateNotice } = await freshNotice(null);
    noteServerBuild("build-1");
    expect(get(serverUpdateNotice)).toBeNull();

    noteServerBuild("build-2");
    expect(get(serverUpdateNotice)).toEqual({ serverBuild: "build-2", clientBuild: null });

    noteServerBuild("build-1");
    expect(get(serverUpdateNotice)).toBeNull();
});

it("suppresses a dismissed build and shows a newer one", async () => {
    const { noteServerBuild, dismissServerUpdateNotice, serverUpdateNotice } = await freshNotice(clientBuild);
    noteServerBuild("build-2");
    dismissServerUpdateNotice();
    expect(get(serverUpdateNotice)).toBeNull();

    noteServerBuild("build-2");
    expect(get(serverUpdateNotice)).toBeNull();

    noteServerBuild("build-3");
    expect(get(serverUpdateNotice)).toEqual({ serverBuild: "build-3", clientBuild });
});
