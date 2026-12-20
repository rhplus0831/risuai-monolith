import { createHash } from "node:crypto";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Chat } from "../../../../shared/database.ts";
import { RESOURCE_KIND } from "../../../../shared/resources.ts";
import { MEMORY_REFRESH_DEADLINE_MS, STRUCTURED_MEMORY_PATH } from "../../../../shared/structuredMemory.ts";
import { warmMutationGraph } from "src/ts/storage/tests/mutationStoresHarness";
import { StoreBackedServer } from "src/ts/storage/tests/storeBackedServer";

// The read path of the detached chat cache over the server's real memory projections: the chats it
// holds are unchanged, their memories are not, so each one needs its projection read again.

const { boundary } = vi.hoisted(() => ({
    boundary: { fetch: null as null | ((path: string, init?: RequestInit) => Promise<Response>) },
}));
vi.mock("src/ts/storage/serverAuth", async () =>
    (await import("src/ts/storage/tests/serverAuthMock")).createServerAuthMockForFetch((path, init) =>
        boundary.fetch!(path, init),
    ),
);
vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
vi.mock("src/ts/network/eventFeed", async () =>
    (await import("src/ts/tests/bootMocks")).createBootMock("eventFeed", { liveFeedCurrent: () => true }),
);

const IDS = ["one", "two", "three", "four", "five", "six"];
const refs = IDS.map((chatId) => ({ chaId: "c", chatId }));
const projectionPath = (id: string) => `${STRUCTURED_MEMORY_PATH}/c/${id}/projection`;
let server: StoreBackedServer | undefined;

/** Stores one memory event of the chat; its summary is what the chat's projection carries. */
function remember(fake: StoreBackedServer, id: string, summary: string) {
    const { memory } = fake.store;
    const { role, data } = fake.chat("c", id)!.data.message[0];
    const hash = createHash("sha256")
        .update(JSON.stringify([role, data]))
        .digest("hex");
    memory.write(
        "c",
        id,
        { epoch: fake.store.epoch(), baseRevision: memory.readContents("c", id).revision },
        {
            events: [
                {
                    id: "promise",
                    title: "Promise",
                    summary,
                    status: "active",
                    participants: [],
                    storyTime: { text: "Morning" },
                    keyLines: [],
                    stateChanges: [],
                    knowledge: [],
                    relationshipShifts: [],
                    openThreads: { add: [], close: [], transitions: [] },
                    writerRun: "writer",
                    sources: [{ messageId: "message", index: 0, hash }],
                },
            ],
        },
    );
}

/** A tab whose cache holds every chat with its first memory, while the server has a second one for each. */
async function bootWithChangedMemories() {
    vi.resetModules();
    const fake = (server = await StoreBackedServer.create());
    boundary.fetch = fake.fetch;
    fake.structuredMemoryReads = true;
    fake.set("presets", "main", [{ id: "prompt", name: "Prompt" }]);
    fake.set("modelPresets", "main", [{ id: "model", name: "Model" }]);
    const chat = (id: string): Chat => ({
        id,
        name: id,
        note: "",
        localLore: [],
        fmIndex: -1,
        memoryMode: "structuredMemory",
        message: [{ chatId: "message", role: "char", data: `Saved ${id}` }],
    });
    fake.store.applyChanges({
        ops: [{ kind: fake.kind("characters"), id: "c", baseRevision: null, data: { chaId: "c", name: "C" } }],
        chats: IDS.map((id) => ({
            characterId: "c",
            chatId: id,
            baseRevision: null,
            ops: [{ op: "create", chat: chat(id) }],
        })),
    });
    for (const id of IDS) remember(fake, id, `First memory of ${id}`);

    const client = await import("src/ts/storage/resourceClient");
    const sync = await import("src/ts/storage/resourceSync.svelte");
    const chats = await import("src/ts/storage/chatStore.svelte");
    const snapshot = await client.readKinds(Object.values(RESOURCE_KIND), { chatSummaries: true });
    sync.seedResources(snapshot);
    chats.seedChats(snapshot.chatSummaries ?? [], snapshot.chatOrders ?? []);
    (await import("src/ts/bootstrap")).installBootRecords(snapshot);
    chats.initializeChats();

    const cache = await import("./detachedChatCache");
    const generation = cache.detachedChatCacheGeneration();
    for (const ref of refs) {
        const data = { ...chat(ref.chatId), hypaV3Data: fake.store.memory.readProjection("c", ref.chatId)!.data };
        const revision = chats.heldChatRevision(ref)!;
        cache.rememberDetachedChat(ref, { revision, data }, true, generation);
    }
    for (const id of IDS) remember(fake, id, `Second memory of ${id}`);

    /** What the read answers: each returned chat's id with its memory. */
    const read = async () => {
        const hits = await cache.cachedDetachedChatsForRead(refs, MEMORY_REFRESH_DEADLINE_MS);
        return refs
            .filter((ref) => hits.has(ref))
            .map((ref) => [ref.chatId, hits.get(ref)!.data.hypaV3Data!.summaries[0].text]);
    };
    return { fake, read };
}

const second = (ids: string[]) => ids.map((id) => [id, `Second memory of ${id}`]);

beforeAll(() => warmMutationGraph(() => import("./detachedChatCache")), 60_000);
beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.useFakeTimers({ toFake: ["Date", "performance", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    vi.stubGlobal("location", { reload: vi.fn(), protocol: "http:", host: "test" });
});
afterEach(() => {
    window.dispatchEvent(new Event("pagehide"));
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    server?.close();
    server = undefined;
});

describe("cached chats whose memories changed", () => {
    it("reads four projections at the same time, never more, and returns every chat with its new memory", async () => {
        const { fake, read } = await bootWithChangedMemories();
        const held: (() => void)[] = [];
        boundary.fetch = async (path, init) => {
            if (path.endsWith("/projection")) await new Promise<void>((resolve) => held.push(resolve));
            return fake.fetch(path, init);
        };
        const reading = read();
        const open: number[] = [];
        try {
            await vi.advanceTimersByTimeAsync(0);
            // Answers one read at a time, so that a waiting one may start in its place.
            while (held.length > 0) {
                open.push(held.length);
                held.shift()!();
                await vi.advanceTimersByTimeAsync(0);
            }
        } finally {
            boundary.fetch = fake.fetch;
            for (const release of held) release();
        }
        expect(await reading).toEqual(second(IDS));
        expect(Math.max(...open)).toBe(4);
    });

    it("leaves out only the chat whose projection read is refused", async () => {
        const { fake, read } = await bootWithChangedMemories();
        fake.failNext = {
            status: 413,
            times: 1,
            match: (path) => path === projectionPath("two"),
            body: { reason: "tooLarge", error: "Memory read refused" },
        };
        expect(await read()).toEqual(second(IDS.filter((id) => id !== "two")));
    });
});
