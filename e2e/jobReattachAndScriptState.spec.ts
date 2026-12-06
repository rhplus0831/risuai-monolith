/** Covers src/ts/bootstrap.ts, src/ts/process/serverCommands.ts, and src/ts/storage/chatStore.svelte.ts. */
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { Chat } from "../shared/database";
import type { GenerationCurrent, GenerationEvent } from "../shared/jobs";
import type { ResourceBatchOp, ResourceReadRequest } from "../shared/resources";
import { chatBindingFixture, modelFixtureOps, promptFixture } from "../util/playwright/modelProfiles.mjs";
import { openCharacterChat } from "../util/playwright/stack.mjs";
import { expect, settle, test } from "./fixtures";
import {
    cleanupCharacter,
    restoreRecords,
    serverChat,
    serverRecord,
    session,
    type Session,
    type SharedRecords,
} from "./multiClient";

async function seedChat(client: Session, restore: SharedRecords, chaId: string, chat: Chat, providerUrl?: string) {
    await client.open();
    // Leave the app before writing fixtures so the browser's save loop cannot race the batch.
    await client.page.goto("/manifest.json");
    const [ui, order] = await Promise.all([
        serverRecord(client, "ui"),
        serverRecord<string[]>(client, "characterOrder"),
    ]);
    client.setEpoch(ui.epoch);
    restore.set("ui", ui.data);
    const ops: ResourceBatchOp[] = [
        {
            kind: "ui",
            id: "main",
            baseRevision: ui.revision,
            data: {
                ...ui.data,
                didFirstSetup: true,
                language: "en",
                useLegacyGUI: true,
                useAutoSuggestions: false,
                useSayNothing: false,
                hideRealm: true,
                sendKeyDesktop: "enter",
            },
        },
        { kind: "characterOrder", id: "main", baseRevision: order.revision, data: [...order.data, chaId] },
        {
            kind: "characters",
            id: chaId,
            baseRevision: null,
            data: { chaId, type: "character", name: `Chat ${chaId.slice(0, 8)}` },
        },
    ];

    if (providerUrl) {
        const [modelPresets, modelProfiles, presets, personas, providers] = await Promise.all([
            serverRecord<{ id: string }[]>(client, "modelPresets"),
            serverRecord<{ id: string }[]>(client, "modelProfiles"),
            serverRecord<{ id: string }[]>(client, "presets"),
            serverRecord<{ id: string }[]>(client, "personas"),
            serverRecord(client, "providers"),
        ]);
        for (const [kind, record] of [
            ["modelPresets", modelPresets],
            ["modelProfiles", modelProfiles],
            ["presets", presets],
            ["providers", providers],
        ] as const)
            restore.set(kind, record.data);
        ops.push(
            ...modelFixtureOps(
                {
                    aiModel: "reverse_proxy",
                    forceReplaceUrl: providerUrl,
                    customProxyRequestModel: "mock",
                    customTokenizer: "tik",
                },
                modelPresets,
                modelProfiles,
            ),
            {
                kind: "presets",
                id: "main",
                baseRevision: presets.revision,
                data: [
                    promptFixture({ ...presets.data[0], mainPrompt: "Reply briefly.", maxResponse: 100 }),
                    ...presets.data.slice(1),
                ],
            },
            {
                kind: "providers",
                id: "main",
                baseRevision: providers.revision,
                data: { ...providers.data, useStreaming: true },
            },
        );
        chat = { ...chat, ...chatBindingFixture(modelPresets, presets, personas) };
    }

    const seeded = await client.api("/api/resources/batch", {
        method: "POST",
        body: JSON.stringify({
            ops,
            chats: [{ characterId: chaId, chatId: chat.id, baseRevision: null, ops: [{ op: "create", chat }] }],
        }),
    });
    expect(seeded.status, JSON.stringify(seeded.body)).toBe(200);
}

async function cleanFixture(client: Session, chaId: string, restore: SharedRecords) {
    if (!restore.size) return;
    try {
        const character = await client.api(`/api/resources/characters/${chaId}`);
        if (character.status === 200) await cleanupCharacter(client, chaId);
        else expect(character.status).toBe(404);
    } finally {
        await restoreRecords(client, restore);
    }
}

test("reloading during a streamed reply reattaches to the same generation and saves one reply", async ({
    context,
    baseURL,
}) => {
    test.setTimeout(180_000);
    const client = await session(context, baseURL!);
    const { page } = client;
    const restore: SharedRecords = new Map();
    const chaId = randomUUID();
    const chatId = "reattach-chat";
    const prompt = "Where will the stream end?";
    const partial = "The stream starts uphill.";
    const remainder = " It ends at the harbor.";
    let releaseProvider = () => {};
    const held = new Promise<void>((resolve) => {
        releaseProvider = resolve;
    });
    const streams: http.ServerResponse[] = [];
    const providerErrors: string[] = [];
    const provider = http.createServer(async (request, response) => {
        try {
            const chunks: Buffer[] = [];
            for await (const chunk of request) chunks.push(chunk);
            const body = JSON.parse(Buffer.concat(chunks).toString());
            if (body.stream !== true) throw new Error("Expected a streaming provider request");
            streams.push(response);
            response.writeHead(200, { "content-type": "text/event-stream" });
            const write = (content: string) =>
                response.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`);
            write(partial);
            await held;
            if (!response.destroyed) {
                write(remainder);
                response.end("data: [DONE]\n\n");
            }
        } catch (error) {
            providerErrors.push(String(error));
            response.destroy();
        }
    });
    const follows: { jobId: string; frames: GenerationEvent[] }[] = [];
    page.on("websocket", (socket) => {
        const match = new URL(socket.url()).pathname.match(/^\/api\/generations\/([^/]+)\/ws$/);
        if (!match) return;
        const frames: GenerationEvent[] = [];
        follows.push({ jobId: match[1], frames });
        socket.on("framereceived", ({ payload }) => frames.push(JSON.parse(String(payload))));
    });
    const consoleErrors: string[] = [];
    page.on("console", (message) => {
        if (message.type() !== "error") return;
        if (
            /^https:\/\/(cdn\.jsdelivr\.net|fonts\.googleapis\.com|fonts\.gstatic\.com)\//.test(
                message.location().url,
            ) &&
            message.text().startsWith("Failed to load resource:")
        )
            return;
        consoleErrors.push(message.text());
    });
    const currentJob = async () => {
        const answer = await client.api<GenerationCurrent | null>(
            `/api/generations/current?characterId=${chaId}&chatId=${chatId}`,
        );
        expect(answer.status, JSON.stringify(answer.body)).toBe(200);
        return answer.body;
    };

    try {
        await once(provider.listen(0, "127.0.0.1"), "listening");
        const providerUrl = `http://127.0.0.1:${(provider.address() as AddressInfo).port}/v1/chat/completions`;
        await seedChat(
            client,
            restore,
            chaId,
            {
                id: chatId,
                name: "Reconnect chat",
                note: "",
                localLore: [],
                fmIndex: -1,
                message: [],
            },
            providerUrl,
        );
        await client.open();
        await openCharacterChat(page, chaId);

        const input = page.locator("textarea.input-text").first();
        await input.fill(prompt);
        await input.press("Enter");
        const rows = page.locator('.risu-chat[data-chat-id]:not([data-chat-id=""])');
        const reply = rows.filter({ hasText: partial }).locator(".chattext");
        await expect(reply).toHaveText(partial, { timeout: 30_000 });
        const job = await currentJob();
        expect(job).toMatchObject({ kind: "send", jobId: expect.any(String) });
        const jobId = job!.jobId;
        const jobFollows = () => follows.filter((follow) => follow.jobId === jobId);
        expect(jobFollows()).toHaveLength(1);
        expect(streams).toHaveLength(1);
        expect(streams[0].destroyed).toBe(false);

        const originalDocument = await client.document();
        await page.reload();
        await expect(input).toBeVisible({ timeout: 30_000 });
        expect((await client.document()).token).not.toBe(originalDocument.token);
        await expect
            .poll(
                () =>
                    jobFollows()
                        .slice(1)
                        .flatMap((follow) => follow.frames),
                { timeout: 30_000 },
            )
            .toEqual(
                expect.arrayContaining([
                    expect.objectContaining({ type: "handoff", owner: "self" }),
                    expect.objectContaining({ type: "accepted", jobId, text: partial }),
                ]),
            );
        await expect(reply).toHaveText(partial);
        expect(await currentJob()).toMatchObject({ jobId });
        expect(streams).toHaveLength(1);
        expect(streams[0].destroyed).toBe(false);

        releaseProvider();
        const fullReply = partial + remainder;
        await expect(reply).toHaveText(fullReply, { timeout: 30_000 });
        await expect
            .poll(() =>
                jobFollows()
                    .slice(1)
                    .flatMap((follow) => follow.frames),
            )
            .toEqual(expect.arrayContaining([expect.objectContaining({ type: "done" })]));
        await expect.poll(currentJob).toBeNull();
        await settle(page);
        const stored = (await serverChat(client, chaId, chatId)).data?.message;
        expect(stored).toMatchObject([
            { role: "user", data: prompt, chatId: expect.any(String) },
            { role: "char", data: fullReply, chatId: expect.any(String) },
        ]);
        await expect(rows).toHaveCount(2);
        for (const message of stored!) {
            await expect(rows.and(page.locator(`[data-chat-id="${message.chatId}"]`)).locator(".chattext")).toHaveText(
                message.data,
            );
        }
        expect(streams).toHaveLength(1);
        expect(providerErrors).toEqual([]);
        expect(client.errors).toEqual([]);
        expect(consoleErrors).toEqual([]);
    } finally {
        releaseProvider();
        try {
            await page.close();
            if (restore.size) await expect.poll(currentJob, { timeout: 30_000 }).toBeNull();
        } finally {
            try {
                await cleanFixture(client, chaId, restore);
            } finally {
                if (provider.listening) {
                    const closed = once(provider, "close");
                    provider.close();
                    provider.closeAllConnections();
                    await closed;
                }
            }
        }
    }
});

test("opening a lazy chat hydrates its script variables without clearing persisted scriptstate", async ({
    context,
    baseURL,
}) => {
    const client = await session(context, baseURL!);
    const { page } = client;
    const restore: SharedRecords = new Map();
    const chaId = randomUUID();
    const chatId = "lazy-script-chat";
    const scriptstate = { $counter: "42", $scene: "harbor" };
    const message = {
        chatId: "script-message",
        role: "char" as const,
        data: "At the {{getvar::scene}}, the count is {{getvar::counter}}.",
    };
    const boots: { summaries: boolean; fullChats: boolean }[] = [];

    try {
        await seedChat(client, restore, chaId, {
            id: chatId,
            name: "Script variables",
            note: "",
            localLore: [],
            fmIndex: -1,
            message: [message],
            scriptstate,
        });
        expect((await serverChat(client, chaId, chatId)).data?.scriptstate).toEqual(scriptstate);
        page.on("request", (request) => {
            const { pathname, searchParams } = new URL(request.url());
            if (pathname === "/api/resources/boot" && request.method() === "POST") {
                const { chatSummaries, chats } = request.postDataJSON();
                boots.push({ summaries: chatSummaries === true, fullChats: chats !== undefined });
            }
            if (pathname === "/api/resources" && request.method() === "GET") {
                boots.push({
                    summaries: searchParams.get("chatSummaries") === "1",
                    fullChats: searchParams.has("chats"),
                });
            }
        });
        client.reads.length = 0;
        await client.open();
        expect(boots.length).toBeGreaterThan(0);
        expect(boots.every(({ summaries, fullChats }) => summaries && !fullChats)).toBe(true);
        expect(
            await page.evaluate(
                async ({ chaId, chatId }) => {
                    const { chatList, findChat } = await import("/src/ts/storage/chatStore.svelte.ts");
                    return {
                        summaryIds: chatList(chaId).map(({ id }) => id),
                        loaded: Boolean(findChat({ chaId, chatId })),
                    };
                },
                { chaId, chatId },
            ),
        ).toEqual({ summaryIds: [chatId], loaded: false });
        const readChat = (read: ResourceReadRequest) =>
            [...(read.chats ?? []), ...(read.chatWindows ?? [])].some(
                ({ characterId, id }) => characterId === chaId && id === chatId,
            );
        expect((client.reads as ResourceReadRequest[]).some(readChat)).toBe(false);

        await openCharacterChat(page, chaId);
        await expect(page.locator(`.risu-chat[data-chat-id="${message.chatId}"] .chattext`)).toHaveText(
            "At the harbor, the count is 42.",
        );
        await settle(page);
        expect((client.reads as ResourceReadRequest[]).some(readChat)).toBe(true);
        expect((await serverChat(client, chaId, chatId)).data?.scriptstate).toEqual(scriptstate);
        expect(client.errors).toEqual([]);
    } finally {
        await page.close();
        await cleanFixture(client, chaId, restore);
    }
});
