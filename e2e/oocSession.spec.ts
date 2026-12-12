import { startProvider, type LoopbackProvider } from "./tests/provider";
import { randomUUID } from "node:crypto";
import type { Database } from "../shared/database.ts";
import { RESOURCE_BOOT_PATH, type ResourceReadRefsResult } from "../shared/resources.ts";
import { chatBindingFixture, modelFixtureOps } from "../util/playwright/modelProfiles.mjs";
import { openApp, openCharacterChat } from "../util/playwright/stack.mjs";
import { expect, settle, test, type Page } from "./fixtures";

const question = "Why did the lantern go out?";
const reply = "The lantern ran out of oil.";
const stoppedQuestion = "Who left the gate open?";
const partialReply = "The watchkeeper might have";

let provider: LoopbackProvider | undefined;
let providerUrl: string;
let heldReplyClosed = false;
let undoSeed: (() => Promise<void>) | undefined;

test.beforeAll(async () => {
    provider = await startProvider(async (req, res) => {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk as Buffer);
        const body = JSON.parse(Buffer.concat(chunks).toString());
        const prompt = JSON.stringify(body.messages ?? []);
        const hold = prompt.includes(stoppedQuestion);
        if (body.stream !== true || (!hold && !prompt.includes(question))) {
            res.writeHead(400, { "content-type": "application/json" });
            res.end(JSON.stringify({ error: "Expected a streamed OOC question" }));
            return;
        }

        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: hold ? partialReply : reply } }] })}\n\n`);
        if (hold) {
            // Keep the stream open until Stop aborts the upstream request.
            res.once("close", () => (heldReplyClosed = true));
        } else {
            res.end("data: [DONE]\n\n");
        }
    });
    providerUrl = `${provider.origin}/v1/chat/completions`;
});

test.afterEach(async ({ page }) => {
    provider?.closeAllConnections();
    if (!undoSeed) return;
    // Leave the app before restoring shared records so its save loop cannot race the cleanup.
    if (!page.isClosed()) await page.goto("about:blank");
    await expect(undoSeed).toPass({ timeout: 15_000 });
    undoSeed = undefined;
});

test.afterAll(async () => {
    await provider?.close();
});

async function seed(page: Page, baseURL: string) {
    const [boot] = await Promise.all([
        page.waitForRequest(
            (request) => new URL(request.url()).pathname === RESOURCE_BOOT_PATH && !!request.headers()["risu-auth"],
        ),
        openApp(page, baseURL),
    ]);
    const auth = boot.headers()["risu-auth"];
    expect(auth).toBeTruthy();
    await settle(page);
    await page.goto("about:blank");

    async function api<T>(path: string, data?: unknown, epoch?: string): Promise<T> {
        const response = await fetch(baseURL + path, {
            method: data === undefined ? "GET" : "POST",
            headers: {
                "risu-auth": auth,
                "content-type": "application/json",
                ...(epoch ? { "x-resource-epoch": epoch } : {}),
            },
            body: JSON.stringify(data),
        });
        if (!response.ok) throw new Error(`${path} returned ${response.status}: ${await response.text()}`);
        return response.json() as Promise<T>;
    }

    const record = <T = unknown>(kind: string, id = "main") =>
        api<{ revision: string; epoch: string; data: T }>(`/api/resources/${kind}/${id}`);
    const [order, modelPresets, modelProfiles, presets, personas, providers] = await Promise.all([
        record<Database["characterOrder"]>("characterOrder"),
        record("modelPresets"),
        record("modelProfiles"),
        record("presets"),
        record("personas"),
        record<Record<string, unknown>>("providers"),
    ]);
    const binding = chatBindingFixture(modelPresets, presets, personas);
    const model = { aiModel: "reverse_proxy", forceReplaceUrl: providerUrl, customProxyRequestModel: "mock" };
    const chaId = randomUUID();
    const character = { chaId, name: `OOC session ${chaId.slice(0, 6)}`, type: "character" };
    const chats = ["Chat A", "Chat B"].map((name) => ({
        ...binding,
        id: randomUUID(),
        name,
        note: "",
        localLore: [],
        fmIndex: -1,
        message: [{ role: "char", data: `The scene opens in ${name}.`, chatId: randomUUID() }],
    }));
    const write = (kind: string, baseRevision: string | null, data: unknown, id = "main") => ({
        kind,
        id,
        baseRevision,
        data,
    });
    await api(
        "/api/resources/batch",
        {
            ops: [
                ...modelFixtureOps(model, modelPresets, modelProfiles),
                write("providers", providers.revision, {
                    ...providers.data,
                    useStreaming: true,
                    customTokenizer: "tik",
                }),
                write("characters", null, character, chaId),
                write("characterOrder", order.revision, [...order.data, chaId]),
            ],
            chats: chats.map((chat) => ({
                characterId: chaId,
                chatId: chat.id,
                baseRevision: null,
                ops: [{ op: "create", chat }],
            })),
        },
        order.epoch,
    );

    undoSeed = async () => {
        const originals = { modelPresets, modelProfiles, providers };
        const [character, currentOrder, settingsOps] = await Promise.all([
            record("characters", chaId),
            record<Database["characterOrder"]>("characterOrder"),
            Promise.all(
                Object.entries(originals).map(async ([kind, original]) =>
                    write(kind, (await record(kind)).revision, original.data),
                ),
            ),
        ]);
        await api(
            "/api/resources/batch",
            {
                ops: [
                    { kind: "characters", id: chaId, baseRevision: character.revision, delete: true },
                    write(
                        "characterOrder",
                        currentOrder.revision,
                        currentOrder.data.filter((entry) => entry !== chaId),
                    ),
                    ...settingsOps,
                ],
            },
            currentOrder.epoch,
        );
    };

    const readChats = () =>
        api<ResourceReadRefsResult>("/api/resources/read", {
            chats: chats.map(({ id }) => ({ characterId: chaId, id })),
        });
    return { chaId, chats, readChats };
}

test("OOC exchanges stay with their chat and Stop leaves an unanswered question", async ({ page, baseURL }) => {
    const {
        chaId,
        chats: [a, b],
        readChats,
    } = await seed(page, baseURL!);
    await openApp(page, baseURL!);
    await openCharacterChat(page, chaId);

    const transcript = page.locator(".default-chat-screen");
    const panel = page.getByRole("dialog", { name: "OOC session", exact: true });
    const composer = panel.getByRole("textbox");
    const send = panel.getByRole("button", { name: "Send", exact: true });
    const stop = panel.getByRole("button", { name: "Stop", exact: true });
    const exchange = (text: string) =>
        panel.getByRole("article").filter({ has: page.getByText(text, { exact: true }) });
    // The composer menu in `src/lib/ChatScreens/DefaultChatScreen.svelte` opens
    // `src/lib/Others/OocPanel.svelte` without leaving the transcript.
    const openPanel = async () => {
        await transcript.locator("div:has(> textarea.input-text) > button:has(> svg.lucide-menu)").click();
        await transcript.getByText("OOC session", { exact: true }).click();
        await expect(composer).toBeVisible();
    };
    const switchChat = async (chat: typeof a) => {
        await panel.getByRole("button", { name: "Close OOC session" }).click();
        await page.getByRole("button", { name: "Go Back", exact: true }).click();
        await page.locator(`button[data-risu-chat-id="${chat.id}"]`).click();
        await expect(transcript.getByText(chat.message[0].data, { exact: true })).toBeVisible();
        await openPanel();
    };

    await expect(transcript.getByText(a.message[0].data, { exact: true })).toBeVisible();
    await openPanel();
    await composer.fill(question);
    // Send and Stop share the active request in `src/ts/ooc/oocSession.svelte.ts`.
    await send.click();
    await expect(exchange(question).getByText(reply, { exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(exchange(question).getByRole("button", { name: "Copy answer" })).toBeVisible();
    await expect(composer).toHaveValue("");
    await expect(transcript.getByText(question, { exact: true })).toHaveCount(0);
    await expect(transcript.getByText(reply, { exact: true })).toHaveCount(0);

    await switchChat(b);
    await expect(panel.getByRole("article")).toHaveCount(0);
    await switchChat(a);
    await expect(exchange(question).getByText(reply, { exact: true })).toBeVisible();

    await composer.fill(stoppedQuestion);
    await send.click();
    const stopped = exchange(stoppedQuestion);
    await expect(stopped.getByText(partialReply, { exact: true })).toBeVisible({ timeout: 20_000 });
    expect(heldReplyClosed).toBe(false);
    await stop.click();
    await expect(stop).toHaveCount(0);
    await expect(send).toBeVisible();
    await expect(stopped.getByText("The OOC session question was stopped. No answer was saved.")).toBeVisible();
    await expect(stopped.getByRole("button", { name: "Retry", exact: true })).toBeEnabled();
    await expect.poll(() => heldReplyClosed).toBe(true);

    await settle(page);
    const { chats: stored } = await readChats();
    const storedA = stored?.find(({ id }) => id === a.id)?.data;
    const storedB = stored?.find(({ id }) => id === b.id)?.data;
    expect(storedA?.message.map(({ role, data, chatId }) => ({ role, data, chatId }))).toEqual(a.message);
    expect(storedB).toBeTruthy();
    expect(Object.values(storedB?.oocLog ?? {})).toEqual([]);
    expect(
        Object.fromEntries(Object.values(storedA?.oocLog ?? {}).map(({ question, answer }) => [question, answer])),
    ).toStrictEqual({ [question]: reply, [stoppedQuestion]: undefined });
});
