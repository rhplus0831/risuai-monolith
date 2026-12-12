import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test } from "./fixtures";
import { restoreRecords, serverRecord, session, type SharedRecords } from "./multiClient";

// Refused local edits remain visible in DefaultChatScreen, Sidebar and MainMenu and can be
// downloaded through RefusedDataBanner's real export dialog without a successful server save.
test("a refused chat stays badged and its banner exports the locally edited message as JSON", async ({
    context,
    baseURL,
}) => {
    const client = await session(context, baseURL!);
    await client.open();
    const { page } = client;
    const ui = await serverRecord(client, "ui");
    client.setEpoch(ui.epoch);
    const originals: SharedRecords = new Map([
        ["ui", ui.data],
        ["characterOrder", (await serverRecord(client, "characterOrder")).data],
    ]);
    const chaId = randomUUID();
    const characterPath = `/api/resources/characters/${chaId}`;
    const batchUrl = "**/api/resources/batch";

    try {
        const chatId = await page.evaluate(async (chaId) => {
            const { settings } = await import("/src/ts/storage/settingsViews.svelte.ts");
            const { createBlankChar, changeChar } = await import("/src/ts/characters.ts");
            const { addCharacter } = await import("/src/ts/storage/characterStore.svelte.ts");
            const { chatList, appendMessage, setChatMeta } = await import("/src/ts/storage/chatStore.svelte.ts");
            const { flushResources } = await import("/src/ts/storage/resourceSync.svelte.ts");
            settings.ui.didFirstSetup = true;
            settings.ui.language = "en";
            settings.ui.theme = "";
            addCharacter({ ...createBlankChar(), chaId, name: "Refused export character" });
            const chatId = chatList(chaId)[0].id;
            const ref = { chaId, chatId };
            setChatMeta(ref, { name: "Refused export chat", pinned: true });
            appendMessage(ref, { role: "user", data: "Original saved message", chatId: "refused-export-message" });
            const folderId = crypto.randomUUID();
            settings.characterOrder = [
                ...settings.characterOrder.filter((entry) => entry !== chaId),
                { id: folderId, name: "Refused export folder", color: "blue", data: [chaId] },
            ];
            await flushResources();
            await changeChar(chaId);
            return chatId;
        }, chaId);

        let refusedRequests = 0;
        await page.route(batchUrl, async (route) => {
            const request = route.request();
            if (request.method() !== "POST") return route.continue();
            const body = request.postDataJSON() as { chats?: { characterId: string; chatId: string }[] };
            const index = body.chats?.findIndex((chat) => chat.characterId === chaId && chat.chatId === chatId) ?? -1;
            if (index < 0) return route.continue();
            refusedRequests += 1;
            await route.fulfill({
                status: 400,
                contentType: "application/json",
                body: JSON.stringify({ error: `chats[${index}]: refused for test` }),
            });
        });

        await page.getByRole("button", { name: /Open most recent chat/ }).click();
        const message = page.locator('.risu-chat[data-chat-id="refused-export-message"]');
        await expect(message).toContainText("Original saved message");
        await message.locator(".button-icon-edit").click();
        const localText = "Locally edited text preserved despite the server refusal.";
        await message.locator("textarea").fill(localText);
        await message.locator(".button-icon-edit").click();

        const refusalAlert = page.locator("[data-alert-dialog]");
        await expect(refusalAlert).toContainText("refused for test");
        await refusalAlert.getByRole("button", { name: "OK", exact: true }).click();
        expect(refusedRequests).toBeGreaterThan(0);
        const banner = page.locator('[data-risu-refused-banner="chat"]');
        await expect(banner).toBeVisible();
        await expect(banner.locator("[data-risu-refused-reason]")).toContainText("refused for test");
        await expect(page.locator('[data-risu-refused-banner="app"]')).toHaveCount(0);

        const navigation = page.getByRole("navigation", { name: "Message navigation" });
        const bannerBox = (await banner.boundingBox())!;
        expect((await navigation.boundingBox())!.y).toBeGreaterThanOrEqual(bannerBox.y + bannerBox.height);
        await navigation.getByRole("button", { name: "Jump to bottom" }).click({ trial: true });

        // Export the refused draft from `src/lib/UI/RefusedDataBanner.svelte` before leaving the chat.
        await banner.locator('[data-risu-refused-action="export"]').click();
        const [download] = await Promise.all([
            page.waitForEvent("download"),
            page.getByRole("button", { name: "Export as JSON", exact: true }).click(),
        ]);
        expect(download.suggestedFilename()).toMatch(/\.json$/);
        const exported = JSON.parse(await readFile((await download.path())!, "utf8"));
        expect(exported.data.message).toEqual(expect.arrayContaining([expect.objectContaining({ data: localText })]));
        await page.getByRole("button", { name: "OK", exact: true }).click();
        await expect(banner).toBeVisible();

        // `src/lib/SideBars/ChatStatusBadge.svelte` appears in `src/lib/SideBars/PinnedChatsRail.svelte`
        // and on the folder and character in `src/lib/SideBars/Sidebar.svelte`.
        const badge = '[role="status"][data-risu-chat-status="refused"]';
        await expect(page.locator(`[data-risu-pinned-chat="${chatId}"]`).locator(badge)).toBeVisible();
        // The status is also part of the folder row's own accessible name.
        const collapsedFolder = page.getByRole("button", { name: /^Refused export folder ·/ });
        await expect(collapsedFolder.locator(badge)).toBeVisible();
        await collapsedFolder.locator('span[role="button"]').click();
        const characterRow = page.locator(`div[role="button"][tabindex="0"]:has([data-char-id="${chaId}"])`).first();
        await expect(characterRow.locator(badge)).toBeVisible();

        await page.evaluate(async () => {
            const { selectCharacter } = await import("/src/ts/storage/selection.svelte.ts");
            selectCharacter(null);
        });
        // At home, `src/lib/UI/MainMenu.svelte` must show the same status on the pinned chat.
        await expect(page.locator(`[data-risu-home-pinned-chat="${chatId}"]`).locator(badge)).toBeVisible();
        const appBanner = page.locator('[data-risu-refused-banner="app"]');
        await expect(appBanner).toBeVisible();
        await appBanner.locator("[data-risu-refused-toggle]").click();
        await expect(appBanner.locator('[data-risu-refused-kind="chat"]')).toContainText("refused for test");
    } finally {
        await page.unroute(batchUrl).catch(() => {});
        if (!page.isClosed()) await page.close();
        try {
            const character = await client.api<{ revision: string }>(characterPath);
            if (character.status !== 404) {
                expect(character.status, JSON.stringify(character.body)).toBe(200);
                const removed = await client.api("/api/resources/batch", {
                    method: "POST",
                    body: JSON.stringify({
                        ops: [{ kind: "characters", id: chaId, baseRevision: character.body.revision, delete: true }],
                    }),
                });
                expect(removed.status, JSON.stringify(removed.body)).toBe(200);
                expect((await client.api(characterPath)).status).toBe(404);
            }
        } finally {
            await restoreRecords(client, originals);
            for (const [kind, data] of originals) {
                expect((await serverRecord(client, kind)).data).toEqual(data);
            }
        }
    }
});
