// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CharacterTrashAction, CharacterTrashAnswer } from "../../../shared/characters.ts";
import type { GenerationProgressEntry } from "../../../shared/events.ts";
import { parseRevisionToken, type ResourceReadRefsResult } from "../../../shared/resources.ts";
import { createResourceTestClient, type ResourceTestClient } from "./testSupport.ts";

const NOW = 2_000_000_000_000;
const clients: ResourceTestClient[] = [];
beforeEach(() => vi.useFakeTimers({ toFake: ["Date"], now: NOW }));
afterEach(async () => {
    vi.restoreAllMocks();
    for (const client of clients.splice(0)) await client.close();
    vi.useRealTimers();
});

async function body<T = Record<string, unknown>>(response: Response, status = 200): Promise<T> {
    const data = await response.json();
    expect(response.status, JSON.stringify(data)).toBe(status);
    return data as T;
}
async function setup() {
    const client = await createResourceTestClient();
    clients.push(client);
    const revision = await client.create("characters", "c", { chaId: "c", name: "Keep me" });
    await body(
        await client.json("/api/resources/batch", {
            chats: ["story", "sibling"].map((chatId) => ({
                characterId: "c",
                chatId,
                baseRevision: null,
                ops: [
                    {
                        op: "create",
                        chat: { name: chatId, message: [{ chatId: "m", role: "user", data: "Keep this" }] },
                    },
                ],
            })),
        }),
    );
    const change = (action: CharacterTrashAction, token = revision) =>
        client.json(`/api/character-trash/${action}`, { characterId: "c", revision: token });
    async function clientRead() {
        return client.json("/api/resources/read", { refs: [{ kind: "characters", id: "c" }], chatCollections: ["c"] });
    }
    return { client, revision, change, read: async () => body<ResourceReadRefsResult>(await clientRead()) };
}

describe("character trash routes", () => {
    it.each(["trash", "restore", "delete"] as const)(
        "requires auth, a valid request, the loaded epoch, and an open maintenance gate for %s",
        async (action) => {
            const { client, revision, read } = await setup();
            const path = `/api/character-trash/${action}`;
            const request = { characterId: "c", revision };
            const before = await read();
            expect(
                (
                    await client.app.request(path, {
                        method: "POST",
                        headers: { "content-type": "application/json" },
                        body: JSON.stringify(request),
                    })
                ).status,
            ).toBe(400);
            for (const invalid of [
                { ...request, extra: true },
                { ...request, characterId: "" },
                { ...request, characterId: {} },
                { ...request, revision: 1 },
            ]) {
                expect(await body(await client.json(path, invalid), 400)).toEqual({
                    error: "InvalidCharacterTrashRequest",
                });
            }
            expect(await body(await client.json(path, request, {}, "old-epoch"), 412)).toMatchObject({
                error: "EpochMismatch",
                epoch: client.epoch,
            });
            await client.context.snapshots.withMaintenance(async () => {
                expect((await client.json(path, request)).status).toBe(503);
            });
            expect(await read()).toEqual(before);
        },
    );

    it("stamps only the first trash transition and restores while generation holds the character", async () => {
        const { client, revision, change } = await setup();
        const marked = await body<CharacterTrashAnswer>(await change("trash"));
        expect(marked).toMatchObject({ characterId: "c", trashTime: NOW, data: { chaId: "c", trashTime: NOW } });
        expect(marked.revision).not.toBe(revision);
        vi.setSystemTime(NOW + 1000);
        expect(await body(await change("trash"))).toEqual(marked);
        const held = {
            jobId: "job",
            characterId: "c",
            chatId: "story",
            kind: "send",
            clientId: "tab",
            startedAt: NOW,
            at: NOW,
        } satisfies GenerationProgressEntry;
        vi.spyOn(client.context.generationJobs, "generationSnapshot").mockReturnValue([held]);
        expect(await body(await change("delete", marked.revision), 409)).toEqual({
            error: "generating",
            revision: marked.revision,
            trashTime: NOW,
        });
        const restored = await body<CharacterTrashAnswer>(await change("restore"));
        expect(restored.trashTime).toBeNull();
        expect("data" in restored && restored.data).not.toHaveProperty("trashTime");
        expect(await body(await change("restore"))).toEqual(restored);
        expect(await body(await change("trash", restored.revision), 409)).toMatchObject({ error: "generating" });
    });

    it("requires trash membership and the exact observed revision even after restore and retrash in the same millisecond", async () => {
        const { revision, change, read } = await setup();
        expect(await body(await change("delete"), 409)).toMatchObject({ error: "notTrashed", revision });
        const marked = await body<CharacterTrashAnswer>(await change("trash"));
        expect(await body(await change("delete"), 409)).toMatchObject({ error: "stale", revision: marked.revision });
        await body(await change("restore", marked.revision));
        const retrash = await body<CharacterTrashAnswer>(await change("trash", marked.revision));
        expect(retrash.trashTime).toBe(marked.trashTime);
        expect(retrash.revision).not.toBe(marked.revision);
        expect(await body(await change("delete", marked.revision), 409)).toMatchObject({
            error: "stale",
            revision: retrash.revision,
        });
        expect((await read()).chatCollections![0].chats).toHaveLength(2);
    });

    it("cascades permanent deletion and refuses every action from a previous incarnation or future revision", async () => {
        const { client, change, read } = await setup();
        const marked = await body<CharacterTrashAnswer>(await change("trash"));
        expect(await body(await change("delete", marked.revision))).toEqual({
            characterId: "c",
            revision: marked.revision,
            trashTime: NOW,
            deleted: true,
        });
        const gone = await read();
        expect(gone.items[0]).toMatchObject({ revision: null, data: null });
        expect(gone.chatCollections).toEqual([{ characterId: "c", order: null, chats: [] }]);
        expect(await body(await change("delete", marked.revision), 409)).toEqual({ error: "stale", revision: null });
        const current = await client.create("characters", "c", { chaId: "c", name: "Replacement" });
        const parsed = parseRevisionToken(current)!;
        for (const action of ["trash", "restore", "delete"] as const) {
            for (const stale of [marked.revision, `${parsed.epoch}:${parsed.seq}:${parsed.revision + 1}`]) {
                expect(await body(await change(action, stale), 409)).toMatchObject({
                    error: "stale",
                    revision: current,
                });
            }
        }
        expect((await read()).items[0]).toMatchObject({ revision: current, data: { name: "Replacement" } });
    });

    it.each(["single", "batch"] as const)(
        "refuses a generic %s delete of trash while allowing active deletion",
        async (mode) => {
            const { client, change, read } = await setup();
            const marked = await body<CharacterTrashAnswer>(await change("trash"));
            const remove = (id: string, revision: string) =>
                mode === "single"
                    ? client.remove("characters", id, `?baseRevision=${revision}`)
                    : client.batch([{ kind: "characters", id, baseRevision: revision, delete: true }]);
            const before = await read();
            const conflict = await body(await remove("c", marked.revision), 409);
            expect(mode === "single" ? conflict : (conflict.conflicts as unknown[])[0]).toMatchObject({
                revision: marked.revision,
                reason: "useCharacterTrash",
            });
            expect(await read()).toEqual(before);
            const active = await client.create("characters", "active", { chaId: "active" });
            await body(await remove("active", active));
            expect((await client.get("characters", "active")).status).toBe(404);
        },
    );

    it.each(["put", "batch put", "batch patch"] as const)(
        "keeps trash membership server-owned through %s while saving other fields",
        async (mode) => {
            const { client, change } = await setup();
            for (const trashed of [false, true]) {
                if (trashed) await body(await change("trash"));
                for (const value of [1, NOW + 1000, 0, null, undefined, -1, "old"]) {
                    const current = await body<{ revision: string; data: Record<string, unknown> }>(
                        await client.get("characters", "c"),
                    );
                    const data = { ...current.data, name: `Edited ${String(value)}`, trashTime: value };
                    const response =
                        mode === "put"
                            ? await client.put("characters", "c", { baseRevision: current.revision, data })
                            : await client.batch([
                                  {
                                      kind: "characters",
                                      id: "c",
                                      baseRevision: current.revision,
                                      ...(mode === "batch put"
                                          ? { data }
                                          : {
                                                patch: {
                                                    set: {
                                                        name: data.name,
                                                        ...(value === undefined ? {} : { trashTime: value }),
                                                    },
                                                    ...(value === undefined ? { remove: ["trashTime"] } : {}),
                                                },
                                            }),
                                  },
                              ]);
                    await body(response);
                    const saved = await body<{ data: Record<string, unknown> }>(await client.get("characters", "c"));
                    expect(saved.data.name).toBe(data.name);
                    expect(saved.data.trashTime).toBe(trashed ? NOW : undefined);
                }
            }
        },
    );

    it("stamps imported trash at server time and preserves zero while removing invalid marks", async () => {
        const { client } = await setup();
        for (const [id, value, expected] of [
            ["old", 1, NOW],
            ["active", 0, 0],
            ["negative", -1, undefined],
            ["nan", NaN, undefined],
            ["string", "1", undefined],
        ] as const) {
            await client.create("characters", id, { chaId: id, trashTime: value });
            expect(
                (await body<{ data: Record<string, unknown> }>(await client.get("characters", id))).data.trashTime,
            ).toBe(expected);
        }
    });
});
