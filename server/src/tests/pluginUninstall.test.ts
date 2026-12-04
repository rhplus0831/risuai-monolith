// @vitest-environment node
import { expect, it, onTestFinished, vi } from "vitest";
import type { PluginUninstallResult } from "../../../shared/pluginUninstall.ts";
import * as changeFeed from "../data/changeFeed.ts";
import { createResourceTestClient, json, type ResourceTestClient } from "./testSupport.ts";

const uninstallPath = "/api/plugins/uninstall";
const removed = { name: "remove", script: "a" };
const kept = { name: "keep", script: "b" };
const storage = {
    shared: "shared-value",
    _pluginStorage: { legacy: "legacy-value" },
    _safeLocalPluginStorage: { safe: "safe-value" },
    _ownedPluginStorage: { "remove\u0000key": "value", remove: { nested: true }, "keep\u0000key": "other" },
};

async function seed(server: ResourceTestClient) {
    const put = async (kind: string, data: unknown) => {
        const current = await server.get(kind, "main");
        const baseRevision = current.ok ? ((await current.json()) as { revision: string }).revision : null;
        const response = await server.put(kind, "main", { data, baseRevision });
        expect(response.status).toBe(200);
        return ((await response.json()) as { revision: string }).revision;
    };
    const baseRevision = await put("plugins", [removed, kept]);
    const storageRevision = await put("pluginStorage", storage);
    return { baseRevision, storageRevision };
}

it.each([true, false])("removes the plugin atomically with deleteOwnedStorage=%s", async (deleteOwnedStorage) => {
    const capture = vi.spyOn(changeFeed, "createChangeFeed");
    onTestFinished(() => capture.mockRestore());
    const server = await createResourceTestClient();
    onTestFinished(server.close);
    const feed = capture.mock.results[0].value as changeFeed.ChangeFeed;
    capture.mockRestore();
    const { baseRevision, storageRevision } = await seed(server);
    const frames: changeFeed.ChangeFeedEvent[] = [];
    onTestFinished(feed.subscribe((frame) => frames.push(frame)));

    const response = await server.json(uninstallPath, { name: removed.name, baseRevision, deleteOwnedStorage });
    expect(response.status).toBe(200);
    const answer = (await response.json()) as PluginUninstallResult;
    const expectedStorage = deleteOwnedStorage
        ? { ...storage, _ownedPluginStorage: { "keep\u0000key": "other" } }
        : storage;
    expect(answer).toMatchObject({
        epoch: server.epoch,
        removedPluginCount: 1,
        removedOwnedCount: deleteOwnedStorage ? 2 : 0,
        plugins: { data: [kept] },
        pluginStorage: { data: expectedStorage },
    });
    expect(answer.plugins?.revision).not.toBe(baseRevision);
    if (deleteOwnedStorage) expect(answer.pluginStorage?.revision).not.toBe(storageRevision);
    else expect(answer.pluginStorage?.revision).toBe(storageRevision);
    expect(await (await server.get("plugins", "main")).json()).toMatchObject(answer.plugins!);
    expect(await (await server.get("pluginStorage", "main")).json()).toMatchObject(answer.pluginStorage!);

    const pluginsRef = { kind: "plugins", id: "main", revision: answer.plugins?.revision };
    const storageRef = { kind: "pluginStorage", id: "main", revision: answer.pluginStorage?.revision };
    expect(frames).toEqual([
        expect.objectContaining({
            type: "change",
            epoch: server.epoch,
            changes: expect.objectContaining({
                resources: deleteOwnedStorage ? [pluginsRef, storageRef] : [pluginsRef],
            }),
        }),
    ]);
});

it("rejects unauthorized, invalid, stale, and maintenance requests without changing either record", async ({
    onTestFinished,
}) => {
    const server = await createResourceTestClient();
    onTestFinished(server.close);
    const { baseRevision, storageRevision } = await seed(server);
    const body = { name: removed.name, baseRevision, deleteOwnedStorage: true };

    const unauthorized = await server.app.request(uninstallPath, json(body));
    expect([400, 401]).toContain(unauthorized.status);
    expect(await unauthorized.json()).toEqual({ error: "No auth header" });
    const stale = await server.json(uninstallPath, body, {}, "stale-epoch");
    expect(stale.status).toBe(412);
    expect(await stale.json()).toEqual({ error: "EpochMismatch", epoch: server.epoch });
    expect((await server.json(uninstallPath, { ...body, deleteOwnedStorage: "true" })).status).toBe(400);

    const conflict = await server.json(uninstallPath, { ...body, baseRevision: "stale-revision" });
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({
        conflicts: [{ kind: "plugins", id: "main", current: baseRevision }],
    });
    await server.context.snapshots.withMaintenance(async () => {
        const response = await server.json(uninstallPath, body);
        expect(response.status).toBe(503);
        expect(response.headers.get("retry-after")).toBe("5");
    });

    expect(await (await server.get("plugins", "main")).json()).toMatchObject({
        revision: baseRevision,
        data: [removed, kept],
    });
    expect(await (await server.get("pluginStorage", "main")).json()).toMatchObject({
        revision: storageRevision,
        data: storage,
    });
});
