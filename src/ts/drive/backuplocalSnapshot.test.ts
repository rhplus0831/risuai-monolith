// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { normalizeCharacter } from "../../../shared/characters.ts";

// File backups against the real export route. For partial backups, the client sends no key list, so
// a profile image another writer commits while the client waits for its flush is selected from the
// snapshot the server archives, and a referenced image the server lacks is reported under the
// client's label. The flush is a stub that stands in for the save cycle (it lets the test commit
// the concurrent change at that point); the inventory, the writer, and the alerts are fakes.
//
// The server's test support is loaded through a computed path, as `storeBackedServer.ts` loads the
// store: a static import would pull the server's sources into the client's `svelte-check` program.

const SERVER_TESTS = "../../../server/src/tests/";

type TestClient = {
    epoch: string;
    context: { beginShutdown(): void };
    request(url: string, init?: RequestInit): Promise<Response>;
    create(kind: string, id: string, data: unknown): Promise<string>;
    put(kind: string, id: string, body: unknown): Promise<Response>;
    close(): Promise<void>;
};
type Support = {
    createResourceTestClient(): Promise<TestClient>;
    hex(key: string): string;
    parseArchive(bytes: Uint8Array): { name: string; data: Buffer }[];
};
let support: Support;

const mocks = vi.hoisted(() => ({
    flush: vi.fn<typeof import("../storage/resourceSync.svelte").flushResources>(async () => ({
        discarded: [],
        refused: [],
    })),
    authFetch: vi.fn<typeof import("../storage/serverAuth").authFetch>(),
    inventory: { current: null as any },
    writer: {
        chunks: [] as Uint8Array[],
        onChunk: vi.fn<(chunk: Uint8Array) => void>(),
        abort: vi.fn(async () => {}),
        close: vi.fn(async () => {}),
    },
    alerts: {
        alertError: vi.fn(),
        alertNormal: vi.fn(),
        alertStore: { set: vi.fn() },
        alertWait: vi.fn(),
        alertMd: vi.fn(),
        alertConfirm: vi.fn(async () => true),
    },
}));

vi.mock("../storage/resourceSync.svelte", async () =>
    (await import("../tests/bootMocks")).createBootMock("resourceSync", {
        flushResources: () => mocks.flush(),
        refusedItems: () => [],
    }),
);
// The refused-change labels' readers: the rune stores do not load in the node environment, and
// these backups have no refused changes to name.
vi.mock("../storage/characterStore.svelte", () => ({ findCharacter: () => undefined }));
vi.mock("../util", () => ({ selectSingleFileHandle: vi.fn(async () => null) }));
vi.mock("../storage/chatStore.svelte", async () =>
    (await import("../storage/tests/chatStoreMock")).createChatStoreMock(),
);
vi.mock("../storage/snapshots.svelte", () => ({ buildBackupInventory: () => mocks.inventory.current }));
vi.mock("../storage/serverAuth", async () =>
    (await import("../storage/tests/serverAuthMock")).createServerAuthMock({
        authFetch: mocks.authFetch,
        getNodeServerProxyAuth: async () => null,
    }),
);
vi.mock("../globalApi.svelte", async () =>
    (await import("../tests/globalApiMock")).createGlobalApiMock({
        LocalWriter: class {
            writer = { abort: mocks.writer.abort };
            async init() {
                return true;
            }
            async write(data: Uint8Array) {
                mocks.writer.chunks.push(new Uint8Array(data));
                mocks.writer.onChunk(data);
            }
            close = mocks.writer.close;
        },
    }),
);
vi.mock("../alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock(mocks.alerts));
vi.mock("src/lang", () => ({
    language: {
        partialBackupFirstConfirm: "first?",
        partialBackupImagesMissing: "Missing images",
        partialBackupSecondConfirm: "second?",
        backupNoKeys: "no API keys in the file",
        imageGeneration: "Image Generation",
        upstreamImport: { roles: { imageReference: "Reference Image" } },
    },
}));

import { setResourceEpoch } from "../storage/resourceClient";
import { SaveLocalBackup, SavePartialLocalBackup } from "./backuplocal";

const alice = (image: string) => normalizeCharacter({ chaId: "alice", name: "Alice", type: "character", image });

function installInventory(image: string) {
    mocks.inventory.current = {
        characters: [{ chaId: "alice", name: "Alice", type: "character", image }],
        personas: [],
        characterOrder: [],
        botPresets: [],
    };
}

async function writeAsset(server: TestClient, key: string) {
    const response = await server.request("/api/write", {
        method: "POST",
        headers: { "file-path": support.hex(key) },
        body: `bytes:${key}`,
    });
    expect(response.status).toBe(200);
}

function archiveBytes() {
    return Buffer.concat(mocks.writer.chunks);
}

/** Alice's image in the archived resource database. */
function archivedImage(bytes: Uint8Array) {
    const database = support.parseArchive(bytes).find((record) => record.name === "resources.sqlite")!;
    const dir = mkdtempSync(path.join(os.tmpdir(), "partial-backup-"));
    const file = path.join(dir, "resources.sqlite");
    writeFileSync(file, database.data);
    const db = new DatabaseSync(file, { readOnly: true });
    try {
        const row = db.prepare("SELECT data FROM resources WHERE kind = ? AND id = ?").get("characters", "alice") as {
            data: string;
        };
        return JSON.parse(row.data).image as string;
    } finally {
        db.close();
        rmSync(dir, { recursive: true, force: true });
    }
}

let server: TestClient | null = null;

async function setup(image: string) {
    server = await support.createResourceTestClient();
    setResourceEpoch(server.epoch);
    installInventory(image);
    const revision = await server.create("characters", "alice", alice(image));
    mocks.authFetch.mockImplementation(async (url: string, init: RequestInit = {}) => {
        const headers = Object.fromEntries(new Headers(init.headers).entries());
        return server!.request(url, { ...init, headers });
    });
    return revision;
}

beforeAll(async () => {
    support = (await import(/* @vite-ignore */ `${SERVER_TESTS}testSupport.ts`)) as Support;
});

afterEach(async () => {
    mocks.flush.mockReset().mockResolvedValue({ discarded: [], refused: [] });
    mocks.authFetch.mockReset();
    mocks.writer.chunks.length = 0;
    mocks.writer.onChunk.mockReset();
    mocks.inventory.current = null;
    vi.clearAllMocks();
    await server?.close();
    server = null;
});

it("aborts the file and reports failure when shutdown interrupts a backup after its manifest", async () => {
    await setup("assets/alice.png");
    await writeAsset(server!, "assets/alice.png");
    mocks.writer.onChunk.mockImplementation((chunk) => {
        if (Buffer.from(chunk).includes("resources.sqlite")) server!.context.beginShutdown();
    });

    await SaveLocalBackup();

    expect(mocks.alerts.alertNormal).not.toHaveBeenCalled();
    expect(mocks.alerts.alertMd).not.toHaveBeenCalled();
    expect(mocks.alerts.alertError).toHaveBeenCalledWith(expect.stringContaining("Backup failed"));
    expect(mocks.writer.abort).toHaveBeenCalledOnce();
    expect(mocks.writer.close).not.toHaveBeenCalled();
});

describe("SavePartialLocalBackup over the real export route", () => {
    it("archives the image another writer committed while the backup waited for the flush", async () => {
        const revision = await setup("assets/old.png");
        await writeAsset(server!, "assets/old.png");
        await writeAsset(server!, "assets/new.png");
        mocks.flush.mockImplementationOnce(async () => {
            const response = await server!.put("characters", "alice", {
                baseRevision: revision,
                data: alice("assets/new.png"),
            });
            expect(response.status).toBe(200);
            return { discarded: [], refused: [] };
        });

        await SavePartialLocalBackup();
        const sent = mocks.authFetch.mock.calls.find(([url]) => url === "/api/backups/export")!;
        expect(JSON.parse(sent[1].body as string)).toEqual({ partial: true });
        const bytes = archiveBytes();
        const records = support.parseArchive(bytes);
        expect(JSON.parse(records[0].data.toString("utf-8"))).toMatchObject({
            partial: true,
            assets: ["assets/new.png"],
            missing: [],
        });
        expect(records.map((record) => record.name)).toEqual(["manifest.json", "resources.sqlite", "assets/new.png"]);
        expect(archivedImage(bytes)).toBe("assets/new.png");
        expect(mocks.alerts.alertNormal).toHaveBeenCalledWith("Success\n\nno API keys in the file");
        expect(mocks.alerts.alertMd).not.toHaveBeenCalled();
    });

    it("reports a referenced image the server lacks under the character's label", async () => {
        await setup("assets/lost.png");
        await SavePartialLocalBackup();
        const records = support.parseArchive(archiveBytes());
        expect(JSON.parse(records[0].data.toString("utf-8"))).toMatchObject({
            partial: true,
            assets: [],
            missing: ["assets/lost.png"],
        });
        expect(mocks.alerts.alertNormal).not.toHaveBeenCalled();
        const report = mocks.alerts.alertMd.mock.calls[0][0] as string;
        expect(report).toContain("**Profile Image** (from *Alice*)");
        expect(report).toContain("*File: assets/lost.png*");
    });
});
