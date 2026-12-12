// @vitest-environment node
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { DEFAULT_RESOURCE_KINDS } from "../data/kinds.ts";
import { REQUEST_HISTORY_SHARE_PATH } from "../../../shared/requestHistory.ts";
import { createResourceTestClient, parseArchive, type ResourceTestClient } from "./testSupport.ts";
import { readSnapshot } from "./stagedRestore.ts";

// Independent of WRITE_ONLY_KINDS: this is the public credential inventory, including readable siblings.
const leaves = [
    ["NAIApiKey"],
    ["elevenLabKey"],
    ["voyageApiKey"],
    ["huggingfaceKey"],
    ["fishSpeechKey"],
    ["stabilityKey"],
    ["falToken"],
    ["deeplOptions", "key"],
    ["deeplXOptions", "token"],
    ["hypaCustomSettings", "key"],
    ["openaiCompatImage", "key"],
    ["wavespeedImage", "key"],
    ["googleSearchCredentials", "apiKey"],
];
const key = (index: number) => `auxiliary-stored-SENTINEL-${String(index).padStart(4, "0")}`;
const siblings = {
    deeplOptions: { freeApi: true },
    deeplXOptions: { url: "https://deeplx.example/translate" },
    hypaCustomSettings: { url: "https://embedding.example/v1", model: "embed" },
    openaiCompatImage: { url: "https://image.example/v1", model: "image", size: "1024x1024", quality: "hd" },
    wavespeedImage: { model: "wave", loras: [{ path: "https://lora.example/a", scale: 0.5 }] },
    googleSearchCredentials: { searchEngineId: "engine-readable" },
};
const getLeaf = (data: Record<string, any>, [field, leaf]: string[]) => (leaf ? data[field]?.[leaf] : data[field]);
function withLeaves(value: (index: number) => unknown) {
    const data: Record<string, any> = structuredClone(siblings);
    leaves.forEach(([field, leaf], index) => {
        if (leaf) data[field][leaf] = value(index);
        else data[field] = value(index);
    });
    return data;
}
const stored = withLeaves(key);
const masked = withLeaves((index) => ({ set: true, hint: String(index).padStart(4, "0") }));
const servers: ResourceTestClient[] = [];
beforeAll(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => {
    await Promise.all(servers.splice(0).map((s) => s.close()));
});
afterAll(() => {
    vi.restoreAllMocks();
});
async function server() {
    // Stored rows predate write-only routes. Seed through normalization at store creation, not through the route under test.
    const s = await createResourceTestClient({
        resourceKinds: DEFAULT_RESOURCE_KINDS.map((kind) =>
            kind.name === "secrets"
                ? {
                      ...kind,
                      normalize: (input, context) => kind.normalize(input === undefined ? stored : input, context),
                  }
                : kind,
        ),
    });
    servers.push(s);
    return s;
}
async function read(s: ResourceTestClient) {
    return (await (await s.get("secrets", "main")).json()) as { revision: string; data: Record<string, any> };
}
async function storedSnapshot(s: ResourceTestClient) {
    const snapshot = await s.context.snapshots.snapshotNow();
    return JSON.parse(
        readSnapshot(path.join(s.savePath, "backups", `${snapshot.id}.sqlite`)).rows.find((r) => r.kind === "secrets")!
            .text,
    );
}
function expectKeys(data: Record<string, any>, value: (index: number) => unknown) {
    leaves.forEach((leaf, index) => expect(getLeaf(data, leaf), leaf.join(".")).toEqual(value(index)));
}

describe("write-only auxiliary credentials", () => {
    it("sets and clears every credential through /api/secrets with masked answers, preserving the LLM route family", async () => {
        const s = await server();
        using reader = new DatabaseSync(path.join(s.savePath, "data", "resources.sqlite"), { readOnly: true });
        const select = reader.prepare("SELECT data FROM resources WHERE kind = 'secrets' AND id = 'main'");
        const committed = () => JSON.parse(select.get()!.data as string);
        for (const [index, leaf] of leaves.entries()) {
            const baseRevision = (await read(s)).revision;
            const value = `replacement-SENTINEL-${String(index + 100).padStart(4, "0")}`;
            const answer = await s.json(`/api/secrets/${leaf.join("/")}`, { value, baseRevision }, { method: "PUT" });
            expect(answer.status).toBe(200);
            expect(answer.headers.get("cache-control")).toBe("no-store");
            const body = (await answer.json()) as { revision: string; epoch: string; data: Record<string, any> };
            expect(body.epoch).toBe(s.epoch);
            expect(body.revision).not.toBe(baseRevision);
            expect(getLeaf(body.data, leaf)).toEqual({ set: true, hint: String(index + 100).padStart(4, "0") });
            expect(JSON.stringify(body)).not.toContain(value);
            expect(getLeaf(committed(), leaf)).toBe(value);
            const cleared = await s.request(
                `/api/secrets/${leaf.join("/")}?baseRevision=${encodeURIComponent(body.revision)}`,
                { method: "DELETE" },
            );
            expect(cleared.status).toBe(200);
            expect(getLeaf(((await cleared.json()) as any).data, leaf)).toEqual({ set: false, hint: "" });
            expect(getLeaf(committed(), leaf)).toBe("");
        }
        const llm = (await (await s.get("llmSecrets", "main")).json()) as { revision: string };
        const answer = await s.json(
            "/api/llm-secrets/openAIKey",
            { value: "llm-SENTINEL-ABCD", baseRevision: llm.revision },
            { method: "PUT" },
        );
        expect(answer.status).toBe(200);
        expect(((await answer.json()) as any).data.openAIKey).toEqual({ set: true, hint: "ABCD" });
    });

    it("refuses stale revisions and stale epochs without changing the stored credential", async () => {
        const s = await server();
        const first = await read(s);
        const write = await s.json(
            "/api/secrets/deeplXOptions/token",
            { value: "new-SENTINEL-ABCD", baseRevision: first.revision },
            { method: "PUT" },
        );
        expect(write.status).toBe(200);
        const current = await read(s);
        for (const method of ["PUT", "DELETE"]) {
            const stale =
                method === "PUT"
                    ? await s.json(
                          "/api/secrets/deeplXOptions/token",
                          { value: "refused-SENTINEL", baseRevision: first.revision },
                          { method },
                      )
                    : await s.request(
                          `/api/secrets/deeplXOptions/token?baseRevision=${encodeURIComponent(first.revision)}`,
                          { method },
                      );
            expect(stale.status).toBe(409);
            expect(await stale.text()).not.toContain("SENTINEL");
            const epoch =
                method === "PUT"
                    ? await s.json(
                          "/api/secrets/deeplXOptions/token",
                          { value: "refused-SENTINEL", baseRevision: current.revision },
                          { method },
                          "stale-epoch",
                      )
                    : await s.request(
                          `/api/secrets/deeplXOptions/token?baseRevision=${encodeURIComponent(current.revision)}`,
                          { method },
                          "stale-epoch",
                      );
            expect(epoch.status).toBe(412);
        }
        expect(await read(s)).toEqual(current);
        expect((await storedSnapshot(s)).deeplXOptions.token).toBe("new-SENTINEL-ABCD");
    });

    it("masks GET, list, read-kinds, read-ref and boot even with a current boot revision", async () => {
        const s = await server();
        const current = await read(s);
        const responses = [
            await s.get("secrets", "main"),
            await s.list("secrets"),
            await s.readKinds("secrets"),
            await s.readRefs([{ kind: "secrets", id: "main" }]),
            await s.json("/api/resources/boot", {
                kinds: ["secrets"],
                known: { records: [{ kind: "secrets", id: "main", revision: current.revision }] },
            }),
        ];
        const bodies: any[] = [];
        for (const response of responses) {
            expect(response.status).toBe(200);
            expect(response.headers.get("cache-control")).toBe("no-store");
            const text = await response.text();
            for (const index of leaves.keys()) expect(text).not.toContain(key(index));
            bodies.push(JSON.parse(text));
        }
        for (const data of [
            bodies[0].data,
            bodies[1].items[0].data,
            bodies[2].kinds.secrets[0].data,
            bodies[3].items[0].data,
            bodies[4].kinds.secrets[0].data,
        ])
            expect(data).toMatchObject(masked);
        expect(await storedSnapshot(s)).toMatchObject(stored);
    });

    it("refuses credential-bearing resource writes and batches atomically while sibling writes keep all keys", async () => {
        const s = await server();
        const current = await read(s);
        for (const [field, leaf] of leaves) {
            for (const value of ["forbidden-SENTINEL", "", { set: false, hint: "" }]) {
                const data = leaf ? { [field]: { [leaf]: value } } : { [field]: value };
                const response = await s.put("secrets", "main", { baseRevision: current.revision, data });
                expect(response.status, `${field}.${leaf ?? ""}`).toBe(400);
                expect(await response.text()).not.toContain("forbidden-SENTINEL");
            }
        }
        const ui = (await (await s.get("ui", "main")).json()) as any;
        const refused = await s.batch([
            { kind: "ui", id: "main", baseRevision: ui.revision, data: { ...ui.data, zoomsize: 77 } },
            {
                kind: "secrets",
                id: "main",
                baseRevision: current.revision,
                data: { deeplOptions: { key: "forbidden-SENTINEL" } },
            },
        ]);
        expect(refused.status).toBe(400);
        expect(((await (await s.get("ui", "main")).json()) as any).revision).toBe(ui.revision);
        expect((await read(s)).revision).toBe(current.revision);
        const readable = { ...siblings, deeplXOptions: { url: "https://edited.example/translate" } };
        const answer = await s.put("secrets", "main", { baseRevision: current.revision, data: readable });
        expect(answer.status).toBe(200);
        const result = (await answer.json()) as any;
        expectKeys(result.data, (index) => ({ set: true, hint: String(index).padStart(4, "0") }));
        expect(result.data).toMatchObject(readable);
        const batch = await s.batch([
            {
                kind: "secrets",
                id: "main",
                baseRevision: result.revision,
                data: { ...readable, googleSearchCredentials: { searchEngineId: "next-engine" } },
            },
        ]);
        expect(batch.status).toBe(200);
        const kept = await storedSnapshot(s);
        expectKeys(kept, key);
        expect(kept.googleSearchCredentials.searchEngineId).toBe("next-engine");
        expect(kept.deeplXOptions.url).toBe("https://edited.example/translate");
    });

    it("blanks all auxiliary keys in full and partial native archives, retaining readable siblings and complete server snapshots", async () => {
        const s = await server();
        for (const partial of [false, true]) {
            const response = await s.json("/api/backups/export", partial ? { partial: true } : {});
            expect(response.status).toBe(200);
            const database = parseArchive(new Uint8Array(await response.arrayBuffer())).find(
                (r) => r.name === "resources.sqlite",
            )!.data;
            for (const index of leaves.keys()) expect(database.indexOf(key(index))).toBe(-1);
            const file = path.join(s.rootDir, `archive-${partial}.sqlite`);
            writeFileSync(file, database);
            const data = JSON.parse(readSnapshot(file).rows.find((r) => r.kind === "secrets")!.text);
            expectKeys(data, () => "");
            expect(data).toMatchObject(siblings);
        }
        expect(await storedSnapshot(s)).toMatchObject(stored);
    });

    it("redacts stored auxiliary key values from support shares even in ordinary text fields", async () => {
        const s = await server();
        const id = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c01";
        const history = s.context.requestHistory;
        history.begin({
            id,
            jobId: null,
            source: "send",
            mode: "main",
            chaId: null,
            chatId: null,
            messageId: null,
            content: true,
        });
        const text = leaves.map((_, index) => key(index)).join(" | ");
        history.setPrompt(id, `Before ${text} after`);
        history.exchange(id, {
            url: "https://example.test",
            header: JSON.stringify({ "x-ordinary": text }),
            body: text,
            response: text,
            success: true,
            date: "d",
        });
        history.finish(id, { status: "success" });
        const response = await s.json(REQUEST_HISTORY_SHARE_PATH, { requestId: id, shared: true }, { method: "PUT" });
        expect(response.status).toBe(200);
        const dir = path.join(s.savePath, "diagnostics", "shared");
        const share = readFileSync(path.join(dir, readdirSync(dir)[0]), "utf8");
        for (const index of leaves.keys()) expect(share).not.toContain(key(index));
        expect(share).toContain(`Before ${leaves.map(() => "[redacted]").join(" | ")} after`);
    });
});
