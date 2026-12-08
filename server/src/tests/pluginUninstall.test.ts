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

async function seed(
    server: ResourceTestClient,
    {
        plugins = [removed, kept],
        pluginStorage = storage,
    }: { plugins?: (typeof removed)[]; pluginStorage?: object } = {},
) {
    const put = async (kind: string, data: unknown) => {
        const current = await server.get(kind, "main");
        const baseRevision = current.ok ? ((await current.json()) as { revision: string }).revision : null;
        const response = await server.put(kind, "main", { data, baseRevision });
        expect(response.status).toBe(200);
        return ((await response.json()) as { revision: string }).revision;
    };
    const baseRevision = await put("plugins", plugins);
    const storageRevision = await put("pluginStorage", pluginStorage);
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
        version: 1,
        epoch: server.epoch,
        removedPluginCount: 1,
        removedOwnedCount: deleteOwnedStorage ? 2 : 0,
        plugins: { state: "changed", baseRevision, removedKeys: [removed.name] },
        pluginStorage: deleteOwnedStorage
            ? { state: "changed", baseRevision: storageRevision, removedKeys: ["remove\u0000key", "remove"] }
            : { state: "unchanged" },
    });
    expect(answer.plugins?.revision).not.toBe(baseRevision);
    if (deleteOwnedStorage) expect(answer.pluginStorage?.revision).not.toBe(storageRevision);
    else expect(answer.pluginStorage?.revision).toBe(storageRevision);
    expect(await (await server.get("plugins", "main")).json()).toMatchObject({
        revision: answer.plugins.revision,
        data: [kept],
    });
    expect(await (await server.get("pluginStorage", "main")).json()).toMatchObject({
        revision: answer.pluginStorage.revision,
        data: expectedStorage,
    });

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

it.each([false, true])(
    "keeps the uninstall acknowledgement compact with deleteOwnedStorage=%s",
    async (deleteOwnedStorage) => {
        const server = await createResourceTestClient();
        onTestFinished(server.close);
        const largePlugin = { ...kept, script: "x".repeat(2 * 1024) };
        const pluginStorage = { ...storage, shared: "y".repeat(2 * 1024) };
        const { baseRevision, storageRevision } = await seed(server, {
            plugins: [removed, largePlugin],
            pluginStorage,
        });

        const response = await server.json(uninstallPath, { name: removed.name, baseRevision, deleteOwnedStorage });
        expect(response.status).toBe(200);
        const text = await response.text();
        expect(Buffer.byteLength(text)).toBeLessThan(1024);
        expect(JSON.parse(text)).toMatchObject({
            removedPluginCount: 1,
            removedOwnedCount: deleteOwnedStorage ? 2 : 0,
            pluginStorage: deleteOwnedStorage
                ? { state: "changed", baseRevision: storageRevision, removedKeys: ["remove\u0000key", "remove"] }
                : { state: "unchanged", revision: storageRevision },
        });
        expect(await (await server.get("plugins", "main")).json()).toMatchObject({ data: [largePlugin] });
        expect(await (await server.get("pluginStorage", "main")).json()).toMatchObject({
            data: deleteOwnedStorage
                ? { ...pluginStorage, _ownedPluginStorage: { "keep\u0000key": "other" } }
                : pluginStorage,
        });
    },
);

it("omits an oversized removed-key summary and exposes the committed storage for readback", async () => {
    const server = await createResourceTestClient();
    onTestFinished(server.close);
    const keys = Array.from({ length: 24 }, (_, index) => `remove\u0000${index}-${"x".repeat(700)}`);
    expect(Buffer.byteLength(JSON.stringify(keys))).toBeGreaterThan(16 * 1024);
    const retained = { "keep\u0000key": "retained" };
    const pluginStorage = {
        shared: "shared-value",
        _ownedPluginStorage: { ...retained, ...Object.fromEntries(keys.map((key) => [key, true])) },
    };
    const { baseRevision, storageRevision } = await seed(server, { pluginStorage });

    const response = await server.json(uninstallPath, { name: removed.name, baseRevision, deleteOwnedStorage: true });
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(Buffer.byteLength(text)).toBeLessThan(1024);
    const answer = JSON.parse(text) as PluginUninstallResult;
    expect(answer).toMatchObject({
        removedOwnedCount: keys.length,
        pluginStorage: { state: "changed", baseRevision: storageRevision, removedKeys: null },
    });
    expect(answer.pluginStorage.revision).not.toBe(storageRevision);
    const readback = await server.get("pluginStorage", "main");
    expect(readback.status).toBe(200);
    expect(await readback.json()).toMatchObject({
        revision: answer.pluginStorage.revision,
        data: { ...pluginStorage, _ownedPluginStorage: retained },
    });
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
