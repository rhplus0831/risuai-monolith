import { startProvider, type LoopbackProvider } from "./tests/provider";
import { randomUUID } from "node:crypto";
import type { ResourceReadRequest } from "../shared/resources";
import { expect, settle, test, type BrowserContext, type Page } from "./fixtures";
import { restoreRecords, serverChat, serverRecord, session, type Session, type SharedRecords } from "./multiClient";
import { cleanupFixture, cleanupSeedCharacter } from "./tests/fixtureCleanup";
import { chatBindingFixture, modelFixtureOps } from "../util/playwright/modelProfiles.mjs";

// Lazy loading in the browser, against the isolated stack of `playwright.config.ts`. What only the
// whole stack shows:
// - the boot reads summaries (no chat), and no chat is loaded at home; selecting a character loads
//   its selected chat only, a cold switch loads the chat on demand and the chat screen shows it;
// - after switching through more chats than the LRU keeps, at most eight idle chats stay loaded
//   beside the selected one, the list is whole, and nothing was written;
// - a rename of a chat that is not loaded (what the chat list does) saves without reading the chat,
//   and a second client converges on it without loading the chat either;
// - a send runs while another chat of the same character is not loaded, and leaves it unloaded.
// The provider is a local mock; no public service is contacted. The character is deleted at the end.

let provider: LoopbackProvider | undefined;
let providerUrl = "";

test.beforeAll(async () => {
    provider = await startProvider(async (req, res) => {
        for await (const _ of req);
        res.writeHead(200, { "content-type": "text/event-stream" });
        for (const chunk of ["Hello ", "lazy ", "reply."]) {
            if (res.destroyed) return;
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: chunk } }] })}\n\n`);
            await new Promise((resolve) => setTimeout(resolve, 100));
        }
        res.write("data: [DONE]\n\n");
        res.end();
    });
    providerUrl = `${provider.origin}/v1/chat/completions`;
});

test.afterAll(async () => {
    await provider?.close();
});

/** The boot cache request or its fallback, and the full chats and windows read after boot. */
function trackReads(client: Session) {
    const boots: { chats: boolean; chatSummaries: boolean }[] = [];
    client.page.on("request", (request) => {
        const url = new URL(request.url());
        if (request.method() === "GET" && url.pathname === "/api/resources") {
            boots.push({
                chats: url.searchParams.get("chats") === "1",
                chatSummaries: url.searchParams.get("chatSummaries") === "1",
            });
        }
        if (request.method() === "POST" && url.pathname === "/api/resources/boot") {
            const body = JSON.parse(request.postData() ?? "{}") as { chats?: unknown; chatSummaries?: unknown };
            boots.push({ chats: body.chats !== undefined, chatSummaries: body.chatSummaries === true });
        }
    });
    return { ...client, boots, reads: client.reads as ResourceReadRequest[] };
}

type TrackedSession = ReturnType<typeof trackReads>;

const CHATS = ["big", ...Array.from({ length: 11 }, (_, i) => `s${i + 1}`)];
const chatRefs = (chats: ResourceReadRequest["chats"] = []) =>
    chats.map(({ characterId, id }) => `${characterId}/${id}`);
const readChatRefs = (reads: ResourceReadRequest[]) =>
    reads.flatMap((read) => [...chatRefs(read.chats), ...chatRefs(read.chatWindows)]);
const message = (id: string, i: number) => ({
    role: i % 2 === 0 ? "user" : "char",
    data: `${id} message ${i}`,
    chatId: `${id}-m${i}`,
});

/** Seeds the character with its twelve chats (`big`: 60 messages, the others 2) and the mock provider. */
async function seed(s: Session, chaId: string, restore: SharedRecords) {
    await s.open();
    // Leave the save loop for a same-origin page before reading seed revisions.
    await s.page.goto("/manifest.json");
    const [ui, order, modelPresets, modelProfiles, presets, personas, providers] = await Promise.all([
        serverRecord(s, "ui"),
        serverRecord<unknown[]>(s, "characterOrder"),
        serverRecord(s, "modelPresets"),
        serverRecord(s, "modelProfiles"),
        serverRecord(s, "presets"),
        serverRecord(s, "personas"),
        serverRecord(s, "providers"),
    ]);
    s.setEpoch(ui.epoch);
    restore.set("ui", ui.data);
    restore.set("characterOrder", order.data);
    restore.set("modelPresets", modelPresets.data);
    restore.set("modelProfiles", modelProfiles.data);
    restore.set("providers", providers.data);
    const character = {
        name: `Lazy ${chaId.slice(0, 6)}`,
        firstMessage: "Hello greeting",
        desc: "",
        notes: "",
        chatFolders: [{ id: "folder-1", name: "Folder", folded: false, color: "" }],
        emotionImages: [],
        bias: [],
        viewScreen: "none",
        globalLore: [],
        chaId,
        type: "character",
        utilityBot: false,
        customscript: [],
        exampleMessage: "",
        creatorNotes: "",
        systemPrompt: "",
        postHistoryInstructions: "",
        alternateGreetings: [],
        tags: [],
        creator: "",
        characterVersion: "",
        personality: "",
        scenario: "",
        firstMsgIndex: -1,
        replaceGlobalNote: "",
        triggerscript: [],
    };
    // A profile on the mock provider, named by the first model preset's main and sub slots.
    const model = { aiModel: "reverse_proxy", forceReplaceUrl: providerUrl, customProxyRequestModel: "mock" };
    // Every chat is bound to that model preset, the first prompt preset, and the first persona: the
    // send below runs only with a complete binding.
    const binding = chatBindingFixture(modelPresets, presets, personas);
    const seeded = await s.api("/api/resources/batch", {
        method: "POST",
        body: JSON.stringify({
            ops: [
                {
                    kind: "ui",
                    id: "main",
                    baseRevision: ui.revision,
                    data: { ...ui.data, didFirstSetup: true, useLegacyGUI: true },
                },
                ...modelFixtureOps(model, modelPresets, modelProfiles),
                {
                    kind: "providers",
                    id: "main",
                    baseRevision: providers.revision,
                    data: { ...providers.data, useStreaming: true, customTokenizer: "tik" },
                },
                { kind: "characters", id: chaId, baseRevision: null, data: character },
                {
                    kind: "characterOrder",
                    id: "main",
                    baseRevision: order.revision,
                    data: [...order.data, chaId],
                },
            ],
            chats: CHATS.map((id) => ({
                characterId: chaId,
                chatId: id,
                baseRevision: null,
                ops: [
                    {
                        op: "create",
                        chat: {
                            id,
                            name: id.toUpperCase(),
                            ...binding,
                            memoryMode: "hypaV3",
                            memoryEnabled: false,
                            message: Array.from({ length: id === "big" ? 60 : 2 }, (_, i) => message(id, i)),
                            ...(id === "s2" ? { folderId: "folder-1" } : {}),
                        },
                    },
                ],
            })),
        }),
    });
    expect(seeded.status, JSON.stringify(seeded.body)).toBe(200);
}

type Store = {
    list: { id: string; name: string; folderId?: string }[];
    loaded: string[];
    selected: string | null;
    screen: boolean;
};

/** The chat module's view of the character in the page: the list, the loaded chats, the selection, the chat screen. */
const store = (page: Page, chaId: string): Promise<Store> =>
    page.evaluate(async (id) => {
        const chatStore = await import("/src/ts/storage/chatStore.svelte.ts");
        const list = chatStore.chatList(id);
        return {
            list: list.map((entry: any) => ({ id: entry.id, name: entry.name, folderId: entry.folderId })),
            loaded: list
                .filter((entry: any) => chatStore.findChat({ chaId: id, chatId: entry.id }))
                .map((e: any) => e.id),
            selected: chatStore.selectedChatId(id),
            screen: document.querySelector(".default-chat-screen") !== null,
        };
    }, chaId);

const selectChat = (page: Page, chaId: string, chatId: string) =>
    page.evaluate(
        async ({ chaId, chatId }) => {
            const { changeChatTo } = await import("/src/ts/globalApi.svelte.ts");
            const chatStore = await import("/src/ts/storage/chatStore.svelte.ts");
            changeChatTo(chatId);
            return {
                selectedAtOnce: chatStore.selectedChatId(chaId),
                loadedAtOnce: chatStore.findChat({ chaId, chatId }) !== undefined,
            };
        },
        { chaId, chatId },
    );

const rename = (page: Page, chaId: string, chatId: string, name: string) =>
    page.evaluate(
        async ({ chaId, chatId, name }) => {
            const chatStore = await import("/src/ts/storage/chatStore.svelte.ts");
            chatStore.setChatMeta({ chaId, chatId }, { name });
        },
        { chaId, chatId, name },
    );

test("boot holds summaries, chats load when selected, the trim keeps eight idle chats, a rename of an unloaded chat saves and converges on a second client without a load, and a send runs beside an unloaded chat", async ({
    context,
    browser,
    baseURL,
}) => {
    const a = trackReads(await session(context, baseURL!));
    const chaId = randomUUID();
    const restore: SharedRecords = new Map();
    let seeded = false;
    let contextB: BrowserContext | undefined;
    try {
        await seed(a, chaId, restore);
        seeded = true;
        contextB = await browser.newContext();
        const b = trackReads(await session(contextB, baseURL!));
        await checkLazyChats(a, b, chaId);
    } finally {
        await cleanupFixture(
            () => contextB?.close(),
            () => context.close(),
            () => provider?.closeAllConnections(),
            async () => {
                if (!restore.size) return;
                // A failed assertion during the send can leave a job finishing its abort.
                await expect(() => cleanupSeedCharacter(a, chaId, seeded)).toPass({ timeout: 20_000 });
            },
            () => restoreRecords(a, restore),
        );
    }
});

async function checkLazyChats(a: TrackedSession, b: TrackedSession, chaId: string) {
    const ref = (chatId: string) => `${chaId}/${chatId}`;
    const expectWindowReads = (ids: string[]) => {
        expect(a.reads.flatMap((read) => chatRefs(read.chats))).toEqual([]);
        expect(a.reads.map((read) => chatRefs(read.chatWindows)).filter((windows) => windows.length > 0)).toEqual(
            ids.map((id) => [ref(id)]),
        );
    };

    // The boot: summaries, no chat; nothing loaded at home.
    a.reads.length = 0;
    a.boots.length = 0;
    await a.open();
    expect(a.boots.length).toBeGreaterThan(0);
    expect(a.boots.every((boot) => boot.chatSummaries && !boot.chats)).toBe(true);
    let view = await store(a.page, chaId);
    expect(view.list.map((entry) => entry.id)).toEqual(CHATS);
    expect(view.list[2]).toEqual({ id: "s2", name: "S2", folderId: "folder-1" });
    expect(view.loaded).toEqual([]);
    expect(readChatRefs(a.reads)).toEqual([]);
    const batchesAtBoot = a.batches.length;

    // Selection loads only the selected chat. Open it through `src/lib/ChatScreens/ClosedChatScreen.svelte`.
    await a.page.locator(`[data-char-id="${chaId}"]`).first().click();
    await a.page.getByRole("button", { name: /Open most recent chat/ }).click();
    await a.page.locator(".default-chat-screen").waitFor({ timeout: 20_000 });
    await expect(a.page.locator(".risu-chat[data-chat-id='big-m59']")).toBeVisible({ timeout: 20_000 });
    view = await store(a.page, chaId);
    expect(view.selected).toBe("big");
    expect(view.loaded).toEqual(["big"]);
    expectWindowReads(["big"]);

    // A cold switch: the selection is immediate, the chat loads, the screen shows it.
    const cold = await selectChat(a.page, chaId, "s5");
    expect(cold).toEqual({ selectedAtOnce: "s5", loadedAtOnce: false });
    await expect(a.page.locator(".risu-chat[data-chat-id='s5-m1']")).toBeVisible({ timeout: 20_000 });
    view = await store(a.page, chaId);
    expect(view.loaded).toEqual(["big", "s5"]);
    expectWindowReads(["big", "s5"]);

    // Through every other chat: each loads once; the trim keeps eight idle ones beside the selected.
    const remainingChats = CHATS.filter((id) => id !== "big" && id !== "s5");
    for (const id of remainingChats) {
        await selectChat(a.page, chaId, id);
        await expect(a.page.locator(`.risu-chat[data-chat-id='${id}-m1']`)).toBeVisible({ timeout: 20_000 });
    }
    await settle(a.page);
    await expect.poll(async () => (await store(a.page, chaId)).loaded.length).toBe(9);
    view = await store(a.page, chaId);
    expect(view.selected).toBe("s11");
    expect(view.loaded).toContain("s11");
    expect(view.loaded).not.toContain("big");
    expect(view.list.map((entry) => entry.id)).toEqual(CHATS);
    expectWindowReads(["big", "s5", ...remainingChats]);
    expect(a.batches).toHaveLength(batchesAtBoot);

    // A rename of a chat that is not loaded (the chat list's write): saved without reading the chat.
    expect(view.loaded).not.toContain("s1");
    a.reads.length = 0;
    await rename(a.page, chaId, "s1", "S1 renamed");
    await settle(a.page);
    const saved = await serverChat(a, chaId, "s1");
    expect(saved.data!.name).toBe("S1 renamed");
    expect(saved.data!.message).toHaveLength(2);
    expect(readChatRefs(a.reads)).not.toContain(ref("s1"));
    view = await store(a.page, chaId);
    expect(view.loaded).not.toContain("s1");
    expect(view.list.find((entry) => entry.id === "s1")?.name).toBe("S1 renamed");

    // A second client: the boot shows the rename as a summary; a later rename converges live from the feed
    // entry's summary, without a load or a read of the character's summary list.
    await b.open();
    let viewB = await store(b.page, chaId);
    expect(viewB.loaded).toEqual([]);
    expect(viewB.list.find((entry) => entry.id === "s1")?.name).toBe("S1 renamed");
    b.reads.length = 0;
    await rename(a.page, chaId, "s2", "S2 renamed");
    await expect
        .poll(async () => (await store(b.page, chaId)).list.find((entry) => entry.id === "s2")?.name, {
            timeout: 15_000,
        })
        .toBe("S2 renamed");
    viewB = await store(b.page, chaId);
    expect(viewB.loaded).toEqual([]);
    expect(viewB.list.find((entry) => entry.id === "s2")?.folderId).toBe("folder-1");
    expect(readChatRefs(b.reads)).toEqual([]);
    expect(b.reads.some((read) => read.chatSummaryCollections?.includes(chaId))).toBe(false);
    expect(b.batches).toHaveLength(0);

    // A send while `big` is not loaded: the reply streams into the selected chat; `big` stays unloaded.
    await selectChat(a.page, chaId, "s3");
    await expect(a.page.locator(".risu-chat[data-chat-id='s3-m1']")).toBeVisible({ timeout: 20_000 });
    const readsBeforeSend = a.reads.length;
    const input = a.page.locator("textarea.input-text").first();
    await input.fill("Send please");
    await input.press("Enter");
    await expect(a.page.locator(".risu-chat").filter({ hasText: "lazy reply." }).last()).toBeVisible({
        timeout: 30_000,
    });
    await settle(a.page);
    view = await store(a.page, chaId);
    expect(view.selected).toBe("s3");
    expect(view.loaded).not.toContain("big");
    expect(readChatRefs(a.reads.slice(readsBeforeSend))).not.toContain(ref("big"));
    const sent = await serverChat(a, chaId, "s3");
    const texts = sent.data!.message.map((entry) => entry.data);
    expect(texts.slice(-2)).toEqual(["Send please", "Hello lazy reply."]);
    // The other client reaches the saved revision through the summary for an unloaded chat.
    await expect
        .poll(
            () =>
                b.page.evaluate(async (chaId) => {
                    const { heldChatRevision } = await import("/src/ts/storage/chatStore.svelte.ts");
                    return heldChatRevision({ chaId, chatId: "s3" });
                }, chaId),
            { timeout: 15_000 },
        )
        .toBe(sent.revision);
    expect((await store(b.page, chaId)).loaded).toEqual([]);
    expect(readChatRefs(b.reads)).toEqual([]);

    // The MCP chat history host reads a character's selected chat loaded on demand; the dataset export
    // reads every chat detached (complete, nothing loaded for it); the HypaV3 modal survives a cold switch.
    const hostRead = await b.page.evaluate(async (id) => {
        const { tabRisuAccessHost } = await import("/src/ts/process/mcp/risuaccess/host.ts");
        const chatStore = await import("/src/ts/storage/chatStore.svelte.ts");
        const before = chatStore.findChat({ chaId: id, chatId: chatStore.selectedChatId(id)! }) !== undefined;
        const messages = await tabRisuAccessHost.currentMessages({ chaId: id } as any);
        return { before, count: messages.length, selected: chatStore.selectedChatId(id) };
    }, chaId);
    expect(hostRead.before).toBe(false);
    expect(hostRead.selected).toBe("big");
    expect(hostRead.count).toBe(60);
    const [download] = await Promise.all([
        a.page.waitForEvent("download"),
        a.page.evaluate(async () => {
            const { exportAsDataset } = await import("/src/ts/storage/exportAsDataset.ts");
            await exportAsDataset();
        }),
    ]);
    const dataset = JSON.parse(
        (await (await import("node:fs/promises")).readFile(await download.path(), "utf-8")) as string,
    ) as {
        name: string;
        chats: { data: string }[];
    }[];
    const mine = dataset.filter((entry) => entry.name.startsWith("Lazy "));
    expect(mine).toHaveLength(CHATS.length);
    expect(mine.map((entry) => entry.chats.length).sort((x, y) => y - x)[0]).toBe(60);
    view = await store(a.page, chaId);
    expect(view.loaded).not.toContain("big");
    const modal = a.page.getByRole("heading", { name: "HypaV3", exact: true });
    await a.page.evaluate(async () => {
        const { hypaV3ModalOpen } = await import("/src/ts/stores.svelte.ts");
        hypaV3ModalOpen.set(true);
    });
    await expect(modal).toBeVisible();
    expect(await selectChat(a.page, chaId, "big")).toEqual({ selectedAtOnce: "big", loadedAtOnce: false });
    await expect(a.page.locator(".risu-chat[data-chat-id='big-m59']")).toBeVisible({ timeout: 20_000 });
    await expect(modal).toBeVisible();

    expect(a.errors).toEqual([]);
    expect(b.errors).toEqual([]);
}
