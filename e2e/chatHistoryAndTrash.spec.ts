import { randomUUID } from "node:crypto";
import { expect, settle, test, type Locator, type Page } from "./fixtures";
import { isolateContext, openApp, unexpectedEgress } from "../util/playwright/stack.mjs";
import {
    CHAT_HISTORY_CHATS_PATH,
    CHAT_HISTORY_DELETE_PATH,
    CHAT_HISTORY_RESTORE_PATH,
    type ChatHistoryRestoreAnswer,
    type ChatHistoryLineagePage,
} from "../shared/chatHistory";
import type { ChatGroup } from "../shared/chats";
import type { Database } from "../shared/database";
import type { ResourceBatchOp, ResourceReadRefsResult, ResourceRecord } from "../shared/resources";

const TRASH_CHAT = {
    name: "Lighthouse log",
    user: "Did the lantern stay lit through the storm?",
    reply: "It stayed lit until dawn.",
};
const KEEP_CHAT = {
    name: "Harbor log",
    user: "When does the ferry leave?",
    reply: "The ferry leaves at noon.",
};

const chatRows = (page: Page) => page.locator("button[data-risu-chat-id]");
const goBack = (page: Page) => page.getByRole("button", { name: "Go Back", exact: true });

async function moveToTrash(page: Page, row: Locator) {
    await row.locator('[role="button"]:has(svg.lucide-trash)').click();
    await expect(page.getByText(`Move "${TRASH_CHAT.name}" to the trash?`, { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "YES", exact: true }).click();
    await expect(row).toHaveCount(0);
}

async function expectTranscript(page: Page, chat: typeof TRASH_CHAT) {
    const transcript = page.locator(".default-chat-screen .chattext");
    await expect(transcript.getByText(chat.user, { exact: true })).toBeVisible();
    await expect(transcript.getByText(chat.reply, { exact: true })).toBeVisible();
}

test("chat trash restores a transcript and chat history recovers it after permanent deletion", async ({
    page,
    baseURL,
}) => {
    const blocked = await isolateContext(page.context());
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    await openApp(page, baseURL!);
    await settle(page);

    // Use the booted app's credentials for fixture writes and for teardown after the tab closes.
    const { auth, epoch } = await page.evaluate(async () => {
        const { getNodeServerProxyAuth } = await import("/src/ts/storage/serverAuth.ts");
        const { getResourceEpoch } = await import("/src/ts/storage/resourceClient.ts");
        return { auth: await getNodeServerProxyAuth(), epoch: getResourceEpoch() };
    });
    async function api<T = unknown>(path: string, body?: object): Promise<T> {
        const response = await fetch(new URL(path, baseURL!), {
            method: body ? "POST" : "GET",
            headers: { "risu-auth": auth, "x-resource-epoch": epoch, "content-type": "application/json" },
            body: body && JSON.stringify(body),
        });
        expect(response.status, `${path}: ${response.ok ? "" : await response.text()}`).toBe(200);
        return response.json();
    }

    const characterId = randomUUID();
    const characterName = `Chat history ${characterId.slice(0, 8)}`;
    const trashId = randomUUID();
    const keepId = randomUUID();
    const orderPath = "/api/resources/characterOrder/main";
    const uiPath = "/api/resources/ui/main";
    const [order, ui] = await Promise.all([
        api<ResourceRecord<Database["characterOrder"]>>(orderPath),
        api<ResourceRecord<{ chatHistoryEnabled: boolean }>>(uiPath),
    ]);
    const chat = (id: string, { name, user, reply }: typeof TRASH_CHAT): ChatGroup => ({
        characterId,
        chatId: id,
        baseRevision: null,
        ops: [
            {
                op: "create",
                chat: {
                    id,
                    name,
                    note: "",
                    localLore: [],
                    message: [
                        { role: "user", data: user, chatId: `user-${id}` },
                        { role: "char", data: reply, chatId: `reply-${id}` },
                    ],
                },
            },
        ],
    });

    try {
        const ops: ResourceBatchOp[] = [
            {
                kind: "characters",
                id: characterId,
                baseRevision: null,
                data: { type: "character", chaId: characterId, name: characterName },
            },
            { kind: "characterOrder", id: "main", baseRevision: order.revision, data: [...order.data, characterId] },
        ];
        if (!ui.data.chatHistoryEnabled) {
            ops.push({
                kind: "ui",
                id: "main",
                baseRevision: ui.revision,
                data: { ...ui.data, chatHistoryEnabled: true },
            });
        }
        await api("/api/resources/batch", { ops, chats: [chat(trashId, TRASH_CHAT), chat(keepId, KEEP_CHAT)] });
        await openApp(page, baseURL!);
        const openCharacter = () => page.locator(`[data-char-id="${characterId}"]`).first().click();
        await openCharacter();

        const activeRow = chatRows(page).and(page.locator(`[data-risu-chat-id="${trashId}"]`));
        const keepRow = chatRows(page).and(page.locator(`[data-risu-chat-id="${keepId}"]`));
        const openTrash = () => page.getByRole("button", { name: "Trash", exact: true }).click();
        const trashedRow = page.getByRole("listitem").filter({ has: page.getByText(TRASH_CHAT.name, { exact: true }) });

        // The actual trash actions in `src/lib/SideBars/SideChatList.svelte` go through
        // `src/ts/checkpoints/chatTrash.ts` with the selected row's revision.
        await test.step("Move the chat to Trash and restore its original transcript", async () => {
            await expect(activeRow).toHaveText(TRASH_CHAT.name);
            await expect(keepRow).toHaveText(KEEP_CHAT.name);
            await moveToTrash(page, activeRow);
            await expect(keepRow).toBeVisible();
            await openTrash();
            await expect(page.getByRole("heading", { name: "Trash (1)", exact: true })).toBeVisible();
            await trashedRow.getByRole("button", { name: "Restore", exact: true }).click();
            await expect(trashedRow).toHaveCount(0);
            await goBack(page).click();
            await expect(activeRow).toHaveText(TRASH_CHAT.name);
            await activeRow.click();
            await expectTranscript(page, TRASH_CHAT);
            await goBack(page).click();
        });

        await test.step("Permanently delete the chat from Trash", async () => {
            await moveToTrash(page, activeRow);
            await openTrash();
            await trashedRow.getByRole("button", { name: "Delete forever", exact: true }).click();
            await expect(page.getByText(`Delete "${TRASH_CHAT.name}" forever?`, { exact: false })).toBeVisible();
            await page.getByRole("button", { name: "YES", exact: true }).click();
            await expect(trashedRow).toHaveCount(0);
            await expect(page.getByRole("heading", { name: "Trash (0)", exact: true })).toBeVisible();
            await goBack(page).click();
            await expect(activeRow).toHaveCount(0);
            await expect(keepRow).toBeVisible();
        });

        // The lineage picked in `src/lib/Setting/Pages/Storage/StorageChatHistory.svelte` opens
        // `src/lib/Others/ChatHistoryDialog.svelte` even after the original chat has gone.
        await test.step("Preview the deleted chat's backup and recover it as a new chat", async () => {
            await openApp(page, new URL("/settings/storage", baseURL!).href);
            const lineages = page.getByRole("region", { name: "Backed-up chats", exact: true });
            const lineage = lineages
                .getByRole("button")
                .filter({ has: page.getByText(characterName, { exact: true }) })
                .filter({ has: page.getByText(TRASH_CHAT.name, { exact: true }) });
            await lineages.getByText("Deleted chats only", { exact: true }).click();

            // Earlier specs can leave backups in this server. Find only our character's lineage.
            const panel = lineages.locator("..");
            const loadMore = lineages.getByRole("button", { name: "Load more", exact: true });
            await expect(panel).toHaveAttribute("aria-busy", "false");
            while ((await lineage.count()) === 0 && (await loadMore.count()) > 0) {
                await loadMore.click();
                await expect(panel).toHaveAttribute("aria-busy", "false");
            }
            await expect(lineage).toContainText("Chat deleted");
            await lineage.click();

            const dialog = page.getByRole("dialog", { name: "Chat history", exact: true });
            // The delete captures before the loss. A scheduled pass may have saved the same content already.
            await dialog
                .getByRole("button", { name: /\b2 messages$/ })
                .first()
                .click();
            const preview = dialog.getByRole("region", { name: "Preview", exact: true });
            await expect(preview.locator("div > p")).toHaveText([
                "User",
                TRASH_CHAT.user,
                "Character",
                TRASH_CHAT.reply,
            ]);
            // `src/ts/checkpoints/chatHistory.svelte.ts` requests a new chat. The server assigns its ID.
            const restored = page.waitForResponse(
                (response) =>
                    new URL(response.url()).pathname === CHAT_HISTORY_RESTORE_PATH &&
                    response.request().method() === "POST",
            );
            await dialog.getByRole("button", { name: "New chat from backup", exact: true }).click();
            const restoreResponse = await restored;
            expect(restoreResponse.status()).toBe(200);
            const restoredChat = (await restoreResponse.json()) as ChatHistoryRestoreAnswer;
            expect(restoredChat.characterId).toBe(characterId);
            expect(restoredChat.chatId).not.toBe(trashId);
            expect(restoredChat.memoryOutcome).toBe("none");
            await expect(page.getByText(`Created chat “${TRASH_CHAT.name} (`, { exact: false })).toBeVisible();
            await page.getByRole("button", { name: "OK", exact: true }).click();
            await settle(page);

            await openApp(page, baseURL!);
            await openCharacter();
            await expect(activeRow).toHaveCount(0);
            await keepRow.click();
            await expectTranscript(page, KEEP_CHAT);
            await goBack(page).click();
            const recovered = chatRows(page).and(page.locator(`[data-risu-chat-id="${restoredChat.chatId}"]`));
            await expect(chatRows(page).first()).toHaveAttribute("data-risu-chat-id", restoredChat.chatId);
            await recovered.click();
            await expectTranscript(page, TRASH_CHAT);
        });

        expect(errors).toEqual([]);
        expect(unexpectedEgress(blocked)).toEqual([]);
    } finally {
        await page.close();
        const {
            items: [character, currentOrder, currentUi],
        } = await api<ResourceReadRefsResult>("/api/resources/read", {
            refs: [
                { kind: "characters", id: characterId },
                { kind: "characterOrder", id: "main" },
                { kind: "ui", id: "main" },
            ],
        });
        if (character.revision) {
            const ops: ResourceBatchOp[] = [
                { kind: "characters", id: characterId, baseRevision: character.revision, delete: true },
                {
                    kind: "characterOrder",
                    id: "main",
                    baseRevision: currentOrder.revision,
                    data: (currentOrder.data as Database["characterOrder"]).filter((entry) => entry !== characterId),
                },
            ];
            if (!ui.data.chatHistoryEnabled) {
                ops.push({
                    kind: "ui",
                    id: "main",
                    baseRevision: currentUi.revision,
                    data: { ...(currentUi.data as object), chatHistoryEnabled: false },
                });
            }
            await api("/api/resources/batch", { ops });
        }
        // Character deletion can itself capture chats, so clear our history after deleting the character.
        const { lineages } = await api<ChatHistoryLineagePage>(`${CHAT_HISTORY_CHATS_PATH}?characterId=${characterId}`);
        for (const { chatId } of lineages) {
            await api(CHAT_HISTORY_DELETE_PATH, { scope: "lineage", characterId, chatId });
        }
    }
});
