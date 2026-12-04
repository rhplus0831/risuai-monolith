import { get } from "svelte/store";
import { beforeEach, expect, it } from "vitest";
import {
    dismissServerUpdateNotice,
    noteServerBuild,
    resetServerUpdateNotice,
    serverUpdateNotice,
} from "./serverUpdateNotice";

beforeEach(resetServerUpdateNotice);

it("shows a different build and clears the notice when the client and server match", () => {
    noteServerBuild("build-2", "build-1");
    expect(get(serverUpdateNotice)).toEqual({ serverBuild: "build-2", clientBuild: "build-1" });

    noteServerBuild("build-1", "build-1");
    expect(get(serverUpdateNotice)).toBeNull();
});

it("uses the first hello as a silent baseline when the client build is unknown", () => {
    noteServerBuild("build-1", null);
    expect(get(serverUpdateNotice)).toBeNull();

    noteServerBuild("build-2", null);
    expect(get(serverUpdateNotice)).toEqual({ serverBuild: "build-2", clientBuild: null });

    noteServerBuild("build-1", null);
    expect(get(serverUpdateNotice)).toBeNull();
});

it("suppresses a dismissed build and shows a newer one", () => {
    noteServerBuild("build-2", "build-1");
    dismissServerUpdateNotice();
    expect(get(serverUpdateNotice)).toBeNull();

    noteServerBuild("build-2", "build-1");
    expect(get(serverUpdateNotice)).toBeNull();

    noteServerBuild("build-3", "build-1");
    expect(get(serverUpdateNotice)).toEqual({ serverBuild: "build-3", clientBuild: "build-1" });
});
