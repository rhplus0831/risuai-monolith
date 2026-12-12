// @vitest-environment node
import { expect, it, vi } from "vitest";
import { Hono } from "hono";
import { loadJobScope } from "../jobs/jobScope.ts";
import { registerGenerationRoutes } from "../routes/generations.ts";
import { createAuthStore } from "../routes/auth.ts";
import type { AppEnv } from "../types.ts";
import { characters, group, kinds, setup, withResolvers } from "./generationJobsHarness.ts";

function pinned() {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    const ended = withResolvers<string>();
    const s = setup({ onJobEnded: ended.resolve });
    const lore = { id: "old-lore", key: "", content: "v1 lore", alwaysActive: true, insertorder: 100 };
    const versionId = "v1";
    const versionKind = kinds.get("characterVersions")!;
    s.store.put(
        versionKind,
        versionId,
        {
            id: versionId,
            characterId: "c",
            label: "v1",
            createdAt: 1,
            card: { name: "Old", desc: "v1", globalLore: [lore] },
        },
        null,
    );
    const head = s.store.get(characters, "c")!;
    s.store.put(
        characters,
        "c",
        {
            ...(head.data as object),
            name: "Head",
            desc: "v2",
            globalLore: [],
            versions: [{ id: versionId, label: "v1", characterVersion: "1", createdAt: 1 }],
        },
        head.revision,
    );
    s.store.applyChanges({ chats: [group(s.revision(), [{ op: "meta", set: { characterVersionId: versionId } }])] });
    return { ...s, ended: ended.promise, versionId, versionKind, lore };
}

it("parses the chat metadata and pinned card once across admission and scope loading", async () => {
    const s = pinned();
    const running = s.run(async (job) =>
        loadJobScope(s.store, kinds, job.context, { admission: job.takeAdmissionSnapshot?.() }),
    );
    const parse = vi.spyOn(JSON, "parse");
    try {
        s.create();
        const scope = await running;
        expect(scope.db.characters[0]).toMatchObject({ name: "Old", chats: [{ characterVersionId: s.versionId }] });
        const rows = parse.mock.results.map((result) => (result.type === "return" ? result.value : null));
        expect({
            metadata: rows.filter((row) => row?.characterVersionId === s.versionId && row.localLore).length,
            snapshots: rows.filter((row) => row?.id === s.versionId && row.card?.name === "Old").length,
        }).toEqual({ metadata: 1, snapshots: 1 });
    } finally {
        parse.mockRestore();
    }
    await s.ended;
});

it("reloads a revised pinned card before using an admission snapshot", async () => {
    const s = pinned();
    const record = s.store.get(s.versionKind, s.versionId)!;
    const running = s.run(async (job) =>
        loadJobScope(s.store, kinds, job.context, { admission: job.takeAdmissionSnapshot?.() }),
    );
    s.create();
    s.store.put(s.versionKind, s.versionId, { ...(record.data as object), card: { name: "Revised" } }, record.revision);
    expect((await running).db.characters[0].name).toBe("Revised");
    await s.ended;
});

it("checks the chat pin again if it changed after admission", async () => {
    const s = pinned();
    const running = s.run(async (job) =>
        loadJobScope(s.store, kinds, job.context, { admission: job.takeAdmissionSnapshot?.() }),
    );
    s.create();
    s.store.applyChanges({ chats: [group(s.revision(), [{ op: "meta", unset: ["characterVersionId"] }])] });
    expect((await running).db.characters[0].name).toBe("Head");
    await s.ended;
});

it("admits a v1 lore override after the head deleted that lore entry", async () => {
    const s = pinned();
    s.store.applyChanges({
        chats: [
            group(s.revision(), [
                {
                    op: "meta",
                    set: {
                        loreOverrides: [{ entry: { ...s.lore, content: "Chat override" }, off: false }],
                    },
                },
            ]),
        ],
    });
    const result = s.jobs.create({ kind: "send", clientId: "tab", context: s.context() }, s.store.epoch());
    expect(result).toMatchObject({ ok: true });
    await s.ended;
});

it.each(["unlisted", "missing record", "another owner"])(
    "returns HTTP 409 characterVersionGone for a pin with %s",
    async (reason) => {
        const s = pinned();
        if (reason === "unlisted") {
            const head = s.store.get(characters, "c")!;
            s.store.put(characters, "c", { ...(head.data as object), versions: [] }, head.revision);
        } else if (reason === "missing record") {
            s.store.delete(s.versionKind, s.versionId, s.store.revisionOf(s.versionKind, s.versionId)!);
        } else {
            s.store.put(characters, "someone-else", { chaId: "someone-else" }, null);
            const record = s.store.get(s.versionKind, s.versionId)!;
            s.store.put(
                s.versionKind,
                s.versionId,
                { ...(record.data as object), characterId: "someone-else" },
                record.revision,
            );
        }
        const app = new Hono<AppEnv>();
        registerGenerationRoutes(app, {
            jobs: s.jobs,
            auth: createAuthStore(s.dir, { bypass: true }),
            limiter: async (_c, next) => next(),
        });
        const response = await app.request("/api/generations", {
            method: "POST",
            headers: { "content-type": "application/json", "x-resource-epoch": s.store.epoch() },
            body: JSON.stringify({ kind: "send", clientId: "tab", context: s.context() }),
        });
        expect(response.status).toBe(409);
        expect(await response.json()).toEqual({ error: "characterVersionGone", versionId: "v1" });
    },
);

it("ends an admitted job with characterVersionGone when its snapshot disappears before scope loading", async () => {
    const s = pinned();
    const release = withResolvers<void>();
    const running = s.run(async (job) => {
        await release.promise;
        loadJobScope(s.store, kinds, job.context, { admission: job.takeAdmissionSnapshot?.() });
    });
    const outcome = running.catch(() => {});
    const jobId = s.create();
    s.store.delete(s.versionKind, s.versionId, s.store.revisionOf(s.versionKind, s.versionId)!);
    release.resolve();
    await outcome;
    await s.ended;
    expect(s.jobs.status(jobId, "tab")).toMatchObject({
        state: "ended",
        terminal: { type: "error", code: "characterVersionGone" },
    });
});
