/** Covers src/lib/Setting/Pages/UserSettings.svelte, src/ts/drive/backuplocal.ts, and server/src/routes/backups.ts. */
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFile, stat } from "node:fs/promises";
import http from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import type { Download } from "@playwright/test";
import type { BackupSnapshotInfo } from "../shared/resources";
import { openCharacterChat } from "../util/playwright/stack.mjs";
import { expect, settle, test, type Page } from "./fixtures";
import { serverChat, serverRecord, session, type BatchBody, type Session } from "./multiClient";

async function backupApi<T>(client: Session, path: string, init?: Parameters<Session["api"]>[1]): Promise<T> {
    const answer = await client.api<T>(path, init);
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    return answer.body;
}

async function openBackups(page: Page) {
    await page.goto("/settings/user");
    await expect(page.getByRole("heading", { name: "Backups", exact: true })).toBeVisible({ timeout: 30_000 });
}

async function startStreamSaver() {
    const resolve = createRequire(import.meta.url).resolve;
    const [iframe, worker] = await Promise.all([
        readFile(resolve("streamsaver/mitm.html")),
        readFile(resolve("streamsaver/sw.js")),
    ]);
    const server = http.createServer((request, response) => {
        const path = request.url?.split("?")[0];
        if (path === "/mitm.html") response.writeHead(200, { "content-type": "text/html" }).end(iframe);
        else if (path === "/sw.js") response.writeHead(200, { "content-type": "text/javascript" }).end(worker);
        else response.writeHead(404).end();
    });
    await once(server.listen(0, "127.0.0.1"), "listening");
    return server;
}

test("a native backup downloaded from Settings restores the character, chat, and settings", async ({
    context,
    baseURL,
}) => {
    test.setTimeout(180_000);
    const client = await session(context, baseURL!);
    const { page } = client;
    page.setDefaultTimeout(30_000);

    const chaId = randomUUID();
    const name = `Backup round trip ${chaId.slice(0, 8)}`;
    const chatId = "backup-chat";
    const message = { chatId: "backup-message", role: "user" as const, data: `Archive message ${chaId}` };
    const marker = `/* Native backup marker ${chaId} */`;
    const listSnapshots = () => backupApi<{ items: BackupSnapshotInfo[] }>(client, "/api/backups");
    const writeBatch = (body: BatchBody) =>
        backupApi(client, "/api/resources/batch", { method: "POST", body: JSON.stringify(body) });
    let originalSnapshots: Set<string> | undefined;
    let original: BackupSnapshotInfo | undefined;
    let download: Download | undefined;
    const streamSaver = await startStreamSaver();

    try {
        // StreamSaver needs its own origin so its download worker has a separate scope from the app's worker.
        await context.route("https://jimmywarting.github.io/StreamSaver.js/mitm.html?*", (route) => {
            const local = new URL("/mitm.html", baseURL);
            local.port = String((streamSaver.address() as AddressInfo).port);
            local.search = new URL(route.request().url()).search;
            return route.fulfill({ status: 302, headers: { location: local.href } });
        });
        await client.open();
        await page.goto("/manifest.json");
        originalSnapshots = new Set((await listSnapshots()).items.map(({ id }) => id));
        // A server snapshot also preserves credentials that a portable archive omits.
        ({ snapshot: original } = await backupApi<{ snapshot: BackupSnapshotInfo }>(client, "/api/backups/snapshot", {
            method: "POST",
            body: JSON.stringify({ label: name }),
        }));
        const ui = await serverRecord(client, "ui");
        client.setEpoch(ui.epoch);
        const order = await serverRecord<string[]>(client, "characterOrder");
        await writeBatch({
            ops: [
                {
                    kind: "ui",
                    id: "main",
                    baseRevision: ui.revision,
                    data: { ...ui.data, customCSS: marker, didFirstSetup: true, language: "en", useLegacyGUI: true },
                },
                { kind: "characters", id: chaId, baseRevision: null, data: { chaId, type: "character", name } },
                { kind: "characterOrder", id: "main", baseRevision: order.revision, data: [...order.data, chaId] },
            ],
            chats: [
                {
                    characterId: chaId,
                    chatId,
                    baseRevision: null,
                    ops: [
                        {
                            op: "create",
                            chat: {
                                id: chatId,
                                name: "Archived chat",
                                note: "",
                                localLore: [],
                                fmIndex: -1,
                                message: [message],
                            },
                        },
                    ],
                },
            ],
        });

        await client.open();
        await openBackups(page);
        await page.getByRole("button", { name: "Save Backup Locally", exact: true }).click();
        const yes = page.getByRole("button", { name: "YES", exact: true });
        [download] = await Promise.all([page.waitForEvent("download"), yes.click()]);
        const archive = await download.path();
        expect(download.suggestedFilename()).toBe("Binary.bin");
        expect((await stat(archive)).size).toBeGreaterThan(0);
        await expect(page.getByText(/^(Success\b|Backup Successful\b)/)).toBeVisible();

        await page.goto("/manifest.json");
        const character = await serverRecord(client, "characters", chaId);
        const seededUi = await serverRecord(client, "ui");
        expect(seededUi.data.customCSS).toBe(marker);
        await writeBatch({
            ops: [
                { kind: "characters", id: chaId, baseRevision: character.revision, delete: true },
                { kind: "ui", id: "main", baseRevision: seededUi.revision, data: { ...seededUi.data, customCSS: "" } },
            ],
        });
        expect((await client.api(`/api/resources/characters/${chaId}`)).status).toBe(404);
        expect((await serverChat(client, chaId, chatId)).data).toBeNull();
        expect((await serverRecord(client, "ui")).data.customCSS).toBe("");

        await client.open();
        await openBackups(page);
        await page.getByRole("button", { name: "Load Backup Locally", exact: true }).click();
        await yes.click();
        await expect(page.getByText(/Confirm loading this backup\?/)).toBeVisible();
        const [chooser] = await Promise.all([page.waitForEvent("filechooser"), yes.click()]);
        const [imported] = await Promise.all([
            page.waitForResponse((response) => new URL(response.url()).pathname === "/api/backups/import"),
            page.waitForEvent("framenavigated", { predicate: (frame) => frame === page.mainFrame() }),
            chooser.setFiles(archive),
        ]);
        expect(imported.ok()).toBe(true);

        await expect(page.getByRole("heading", { name: "Backups", exact: true })).toBeVisible({ timeout: 30_000 });
        await page.keyboard.press("Escape");
        await expect(page.locator(`[data-char-id="${chaId}"]`).first()).toBeVisible({ timeout: 30_000 });
        await openCharacterChat(page, chaId);
        await expect(page.locator(`.risu-chat[data-chat-id="${message.chatId}"] .chattext`)).toHaveText(message.data);
        await settle(page);
        expect((await serverRecord(client, "characters", chaId)).data.name).toBe(name);
        expect((await serverChat(client, chaId, chatId)).data?.message).toMatchObject([message]);
        const restoredUi = await serverRecord(client, "ui");
        expect(restoredUi.epoch).not.toBe(ui.epoch);
        expect(restoredUi.data.customCSS).toBe(marker);
    } finally {
        try {
            try {
                await download?.delete();
            } finally {
                await page.close();
                if (original) {
                    client.setEpoch((await serverRecord(client, "ui")).epoch);
                    await backupApi(client, `/api/backups/${original.id}/restore`, { method: "POST" });
                }
                if (originalSnapshots) {
                    // Remove the manual snapshot and the safety snapshots made by the two restores.
                    for (const { id } of (await listSnapshots()).items) {
                        if (!originalSnapshots.has(id))
                            await backupApi(client, `/api/backups/${id}`, { method: "DELETE" });
                    }
                }
                if (original) {
                    expect((await client.api(`/api/resources/characters/${chaId}`)).status).toBe(404);
                    expect((await serverChat(client, chaId, chatId)).data).toBeNull();
                }
            }
        } finally {
            const closed = once(streamSaver, "close");
            streamSaver.close();
            streamSaver.closeAllConnections();
            await closed;
        }
    }
});
