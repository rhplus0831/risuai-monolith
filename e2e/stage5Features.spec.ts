import { randomUUID } from "node:crypto";
import { startProvider } from "./tests/provider";
import { DATA_HEALTH_SCAN_PATH, type DataHealthReport } from "../shared/dataHealth";
import type { Chat, loreBook, ModelPreset, RisuPersona } from "../shared/database";
import type { ItemFolder } from "../shared/itemFolders";
import type { RisuPlugin } from "../shared/plugins";
import type { ResourceBatchOp, ResourceRecord } from "../shared/resources";
import { chatBindingFixture, modelFixtureOps } from "../util/playwright/modelProfiles.mjs";
import { expect, settle, test, type Locator, type Page } from "./fixtures";
import {
    emptyChat,
    serverChat,
    serverChatList,
    serverRecord,
    session,
    type BatchBody,
    type Session,
} from "./multiClient";

type NamedPreset = { id: string; name: string; promptTemplate?: unknown[] };
type PluginStorage = { _ownedPluginStorage?: Record<string, unknown>; _pluginStorage?: Record<string, unknown> };
type MainKind =
    | "ui"
    | "personas"
    | "personaFolders"
    | "presets"
    | "presetFolders"
    | "modelPresets"
    | "modelProfiles"
    | "modelPresetFolders"
    | "plugins"
    | "pluginFolders"
    | "pluginStorage"
    | "pluginPermissions"
    | "characterOrder";

const emptyOptionalRecords: Partial<Record<MainKind, unknown>> = {
    plugins: [],
    pluginStorage: {},
    pluginPermissions: { grants: {}, lastGrantTime: {} },
};

const button = (scope: Page | Locator, name: string | RegExp) => scope.getByRole("button", { name, exact: true });
const dialog = (page: Page) => page.locator("[data-alert-dialog]:visible");
const atPath = (path: string) => (url: URL) => url.pathname === path;

async function batch(client: Session, body: BatchBody) {
    const response = await client.api("/api/resources/batch", { method: "POST", body: JSON.stringify(body) });
    expect(response.status, JSON.stringify(response.body)).toBe(200);
}

async function mainRecord(client: Session, kind: MainKind) {
    const response = await client.api<ResourceRecord & { epoch: string }>(`/api/resources/${kind}/main`);
    if (response.status === 404 && Object.hasOwn(emptyOptionalRecords, kind)) return null;
    expect(response.status, kind).toBe(200);
    client.setEpoch(response.body.epoch);
    return response.body;
}

/** Snapshot persistent settings before seeding. Character favorites are stored inside ui. */
async function snapshot(client: Session, kinds: MainKind[]) {
    const records = await Promise.all(kinds.map(async (kind) => [kind, await mainRecord(client, kind)] as const));
    await client.page.goto("/manifest.json");
    return new Map(records);
}

function writeMain(saved: Awaited<ReturnType<typeof snapshot>>, kind: MainKind, data: unknown): ResourceBatchOp {
    return { kind, id: "main", baseRevision: saved.get(kind)?.revision ?? null, data };
}

async function characters(client: Session) {
    const response = await client.api<{ items: ResourceRecord<{ name: string }>[] }>("/api/resources/characters");
    expect(response.status).toBe(200);
    return response.body.items;
}

async function restore(
    client: Session,
    saved: Awaited<ReturnType<typeof snapshot>>,
    fixture?: { ids: string[]; duplicateName?: string },
) {
    // The API session retains its auth after closing the page. Stop the browser save loop first.
    await client.page.close();
    const ops: ResourceBatchOp[] = [];
    if (fixture) {
        for (const { id, revision, data } of await characters(client)) {
            if (
                fixture.ids.includes(id) ||
                (fixture.duplicateName !== undefined && data.name === fixture.duplicateName)
            ) {
                // Character deletion cascades to its chats and chat order in the same transaction.
                ops.push({ kind: "characters", id, baseRevision: revision, delete: true });
            }
        }
    }
    for (const [kind, original] of saved) {
        const current = await mainRecord(client, kind);
        if (current?.revision === original?.revision) continue;
        // A singleton created by a fixture can be reset to its empty payload through the API.
        ops.push({
            kind,
            id: "main",
            baseRevision: current?.revision ?? null,
            data: original ? original.data : emptyOptionalRecords[kind],
        });
    }
    if (ops.length) await batch(client, { ops });
}

async function boot(context: Session["context"], baseURL: string) {
    const client = await session(context, baseURL);
    client.page.setDefaultTimeout(15_000);
    await client.open();
    return client;
}

function englishUi(record: ResourceRecord | null | undefined) {
    return { ...(record?.data as object), didFirstSetup: true, language: "en", useLegacyGUI: true };
}

function disabledPlugin(name: string): RisuPlugin {
    return {
        name,
        script: `//@name ${name}\n//@api 3.0\n`,
        version: "3.0",
        enabled: false,
        arguments: {},
        realArg: {},
        customLink: [],
        argMeta: {},
    };
}

function chatSeed(characterId: string, chat: Chat) {
    return { characterId, chatId: chat.id, baseRevision: null, ops: [{ op: "create" as const, chat }] };
}

async function answerInput(page: Page, prompt: string, value: string) {
    const alert = dialog(page);
    await expect(alert.getByText(prompt, { exact: true })).toBeVisible();
    await alert.locator("#alert-input").fill(value);
    await button(alert, "OK").click();
    await expect(alert).toBeHidden();
}

async function openPlugins(page: Page) {
    await page.goto("/settings/plugins");
    // Wait for the lazy page before checking whether a particular plugin or folder was restored.
    await expect(button(page, "New folder")).toBeVisible({ timeout: 30_000 });
}

function pluginRow(page: Page, name: string) {
    return page.locator('[aria-labelledby="show-params"]').filter({ has: page.getByText(name, { exact: true }) });
}

test("Stage 5A: health scans and atomic plugin uninstall remove owned data", async ({ context, baseURL, request }) => {
    const serverOrigin = process.env.RISU_E2E_SERVER_URL ?? "http://127.0.0.1:6101";
    const health = await request.get(`${serverOrigin}/health`);
    expect(health.status()).toBe(200);
    expect(await health.json()).toEqual({ status: "ok" });

    const client = await boot(context, baseURL!);
    const { page } = client;
    const plugins = await serverRecord<RisuPlugin[]>(client, "plugins");
    const saved = await snapshot(client, ["ui", "plugins", "pluginFolders", "pluginStorage", "pluginPermissions"]);
    const name = `Stage5A-${randomUUID()}`;
    const owned = { [`${name}\u0000first`]: "first value", [`${name}\u0000second`]: "second value" };
    const originalStorage = (saved.get("pluginStorage")?.data ?? {}) as PluginStorage;
    const storage = {
        ...originalStorage,
        _ownedPluginStorage: { ...originalStorage._ownedPluginStorage, ...owned },
        _pluginStorage: { ...originalStorage._pluginStorage, [name]: "shared value to preserve" },
    };

    try {
        await batch(client, {
            ops: [
                writeMain(saved, "ui", englishUi(saved.get("ui"))),
                writeMain(saved, "plugins", [...plugins.data, disabledPlugin(name)]),
                writeMain(saved, "pluginStorage", storage),
            ],
        });
        expect((await serverRecord(client, "pluginStorage")).data).toMatchObject(storage);

        // The scan in `src/lib/Setting/Pages/Storage/StorageHealth.svelte` reports the seeded data.
        await test.step("Scan Data Health from Storage settings", async () => {
            await page.goto("/settings/storage");
            const panel = page.getByRole("region", { name: "Data health", exact: true });
            const [scan] = await Promise.all([
                page.waitForResponse((response) => new URL(response.url()).pathname === DATA_HEALTH_SCAN_PATH),
                button(panel, "Scan data").click(),
            ]);
            expect(scan.status()).toBe(200);
            expect((await scan.json()) as DataHealthReport).toMatchObject({ integrity: "ok", totalFindings: 0 });
            await expect(panel.getByText("Database integrity: OK", { exact: true })).toBeVisible();
            await expect(panel.getByText("No data health issues found.", { exact: true })).toBeVisible();
        });

        // Exercise the stored-data checkbox in `src/lib/Setting/Pages/PluginSettings.svelte`.
        await test.step("Remove the plugin and its data in the same response", async () => {
            await openPlugins(page);
            const row = pluginRow(page, name);
            await expect(row).toBeVisible();
            await button(row, "Remove plugin").click();
            await dialog(page).getByRole("checkbox", { name: "Also delete its stored data", exact: true }).check();
            const [uninstall] = await Promise.all([
                page.waitForResponse((response) => new URL(response.url()).pathname === "/api/plugins/uninstall"),
                button(dialog(page), "YES").click(),
            ]);
            expect(uninstall.status()).toBe(200);
            for (const reload of [false, true]) {
                if (reload) {
                    await page.reload();
                    await expect(button(page, "New folder")).toBeVisible({ timeout: 30_000 });
                }
                await expect(row).toHaveCount(0);
                expect((await serverRecord<RisuPlugin[]>(client, "plugins")).data).toEqual(plugins.data);
                const { data } = await serverRecord<PluginStorage>(client, "pluginStorage");
                expect(data._ownedPluginStorage).toEqual(originalStorage._ownedPluginStorage ?? {});
                expect(data._pluginStorage).toEqual(storage._pluginStorage);
            }
        });
        expect(client.errors).toEqual([]);
    } finally {
        await restore(client, saved);
    }
});

const greeting = "Welcome to the observatory.";
const mockReply = "The telescope is ready.";

function loreEntry(comment: string): loreBook {
    return {
        id: randomUUID(),
        comment,
        key: comment.toLowerCase(),
        secondkey: "",
        content: `${comment} details`,
        mode: "normal",
        alwaysActive: false,
        selective: false,
        useRegex: false,
        insertorder: 100,
        bookVersion: 2,
    };
}

function transcriptRow(page: Page, id: string) {
    return page.locator(`.default-chat-screen [data-chat-id="${id}"]`);
}

async function openLoreEditor(page: Page) {
    // The sidebar's lorebook tab uses an unlabeled icon. Only the editor is opened through stores.
    await page.evaluate(async () => {
        const stores = await import("/src/ts/stores.svelte.ts");
        stores.sideBarStore.set(true);
        stores.botMakerMode.set(true);
        stores.CharConfigSubMenu.set(3);
    });
    await expect(page.getByRole("heading", { name: "Lorebook", exact: true })).toBeVisible();
}

async function mockProvider() {
    const prompts: unknown[] = [];
    const provider = await startProvider(async (request, response) => {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks).toString());
        prompts.push(body.messages);
        if (body.stream) {
            response.writeHead(200, { "content-type": "text/event-stream" });
            response.end(
                `data: ${JSON.stringify({ choices: [{ delta: { content: mockReply } }] })}\n\ndata: [DONE]\n\n`,
            );
        } else {
            response.writeHead(200, { "content-type": "application/json" });
            response.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: mockReply } }] }));
        }
    });
    return {
        url: `${provider.origin}/v1/chat/completions`,
        prompts,
        close: () => provider.close("force"),
    };
}

test("Stage 5B: persona search, prompt and lore editing, chat controls and desktop send", async ({
    context,
    baseURL,
}) => {
    const client = await boot(context, baseURL!);
    const { page } = client;
    const [presets, modelPresets, modelProfiles, personas, order] = await Promise.all([
        serverRecord<NamedPreset[]>(client, "presets"),
        serverRecord<ModelPreset[]>(client, "modelPresets"),
        serverRecord<unknown[]>(client, "modelProfiles"),
        serverRecord<RisuPersona[]>(client, "personas"),
        serverRecord<string[]>(client, "characterOrder"),
    ]);
    const saved = await snapshot(client, [
        "ui",
        "personas",
        "personaFolders",
        "presets",
        "modelPresets",
        "modelProfiles",
        "characterOrder",
    ]);
    const chaId = randomUUID();
    const chatId = randomUUID();
    const otherChatId = randomUUID();
    const chatPath = `/chat/${chaId}/${chatId}`;
    const searchPersona = { ...personas.data[0], id: randomUUID(), name: "Observatory Guide", note: "Stargazer" };
    const rootPersona = { ...personas.data[0], id: randomUUID(), name: "Station Guard", note: "" };
    const folder: ItemFolder = { id: randomUUID(), name: "Astronomy", data: [searchPersona.id] };
    const lore = ["Telescope", "Moon map", "Logbook"].map(loreEntry);
    const items = [
        { type: "plain", name: "Observatory instructions", text: "Be helpful.", role: "system", type2: "main" },
        { type: "chat", name: "Observatory history", rangeStart: 0, rangeEnd: "end" },
    ];
    const messages: Chat["message"] = Array.from({ length: 14 }, (_, index) => ({
        chatId: randomUUID(),
        role: index % 2 === 0 ? "user" : "char",
        data: Array.from({ length: 5 }, (_, line) => `Observation ${index + 1}, line ${line + 1}.`).join("\n\n"),
    }));
    const binding = chatBindingFixture(modelPresets, presets, personas);
    const provider = await mockProvider();

    try {
        await batch(client, {
            ops: [
                writeMain(saved, "ui", { ...englishUi(saved.get("ui")), sendKeyDesktop: "enter" }),
                writeMain(saved, "personas", [...personas.data, searchPersona, rootPersona]),
                writeMain(saved, "personaFolders", [
                    ...((saved.get("personaFolders")?.data ?? []) as ItemFolder[]),
                    folder,
                ]),
                writeMain(saved, "presets", [{ ...presets.data[0], promptTemplate: items }, ...presets.data.slice(1)]),
                ...modelFixtureOps(
                    { aiModel: "reverse_proxy", forceReplaceUrl: provider.url, customProxyRequestModel: "mock" },
                    modelPresets,
                    modelProfiles,
                ),
                writeMain(saved, "characterOrder", [...order.data, chaId]),
                {
                    kind: "characters",
                    id: chaId,
                    baseRevision: null,
                    data: { chaId, type: "character", name: "Astronomer", firstMessage: greeting, globalLore: lore },
                },
            ],
            chats: [
                chatSeed(chaId, { ...emptyChat(chatId, binding), message: messages }),
                chatSeed(chaId, emptyChat(otherChatId, binding)),
            ],
        });

        // The filter in `src/lib/Setting/Pages/PersonaSettings.svelte` also searches notes.
        await test.step("Find a persona inside a folder by its note", async () => {
            await page.goto("/settings/persona");
            const search = page.getByPlaceholder("Search personas by name or note");
            const match = page.locator(`[data-risu-id="${searchPersona.id}"]`);
            const nonmatch = page.locator(`[data-risu-id="${rootPersona.id}"]`);
            await expect(nonmatch).toBeVisible({ timeout: 30_000 });
            await expect(match).toHaveCount(0);
            await search.fill("Stargazer");
            await expect(match).toBeVisible();
            await expect(match).toContainText("Astronomy");
            await expect(nonmatch).toHaveCount(0);
        });

        // Drive the bulk and add controls in `src/lib/Setting/Pages/PromptSettings.svelte`.
        await test.step("Expand and collapse prompt items, then add by type", async () => {
            await page.goto("/settings/prompt-template");
            const blockNames = page.locator(".contain input").and(page.getByRole("textbox"));
            await button(page, "Expand All").click();
            await expect(blockNames).toHaveCount(items.length);
            for (const [index, { name }] of items.entries()) await expect(blockNames.nth(index)).toHaveValue(name);
            await button(page, "Collapse All").click();
            await expect(blockNames).toHaveCount(0);
            await page.getByRole("combobox", { name: "Add by Type" }).selectOption("authornote");
            await button(page, "Add prompt item").click();
            await expect(page.getByText("Author's Note", { exact: true }).filter({ visible: true })).toBeVisible();
            await settle(page);
            const persisted = await serverRecord<NamedPreset[]>(client, "presets");
            expect(persisted.data[0].promptTemplate).toMatchObject([...items, { type: "authornote" }]);
        });

        // `src/lib/SideBars/LoreBook/LoreBookList.svelte` applies the toolbar action to selected rows.
        await test.step("Bulk edit two lore entries and leave the third alone", async () => {
            await page.goto(chatPath);
            await openLoreEditor(page);
            await button(page, "Select").click();
            for (const entry of lore.slice(0, 2)) {
                await page.getByRole("checkbox", { name: `Select ${entry.comment}`, exact: true }).check();
            }
            await expect(page.getByRole("status").filter({ hasText: "2 selected" })).toBeVisible();
            await button(page, "Always Active ON").click();
            await settle(page);
            await page.reload();
            await openLoreEditor(page);
            for (const entry of lore) await expect(button(page, entry.comment)).toBeVisible();
            expect((await serverRecord(client, "characters", chaId)).data.globalLore).toMatchObject(
                lore.map((entry, index) => ({ id: entry.id, alwaysActive: index < 2 })),
            );
            await page.goto(chatPath);
        });

        const firstMessage = page.locator('.default-chat-screen [data-chat-index="-1"] .chattext');
        const toggle = page.locator("[data-toggle-first-message]");
        const nav = page.getByRole("navigation", { name: "Message navigation" });
        const last = transcriptRow(page, messages.at(-1)!.chatId!);

        // Use the navigation controls in `src/lib/ChatScreens/DefaultChatScreen.svelte`.
        await test.step("Navigate to the greeting, neighboring messages, a turn and the bottom", async () => {
            await expect(last).toBeInViewport({ timeout: 30_000 });
            await button(nav, "Jump to message number").click();
            await answerInput(page, `Enter a message number (1–${messages.length})`, "8");
            const eighth = transcriptRow(page, messages[7].chatId!);
            await expect(eighth).toHaveClass(/\bring-primary-500\b/);
            await expect(eighth).toBeInViewport();
            await button(nav, "Previous message").click();
            const seventh = transcriptRow(page, messages[6].chatId!);
            await expect(seventh).toHaveClass(/\bring-primary-500\b/);
            await expect(seventh).toBeInViewport();

            await button(nav, "Jump to top").click();
            await expect(firstMessage).toHaveText(greeting);
            await expect(firstMessage).toBeInViewport();
            await button(nav, "Next message").click();
            const first = transcriptRow(page, messages[0].chatId!);
            await expect(first).toHaveClass(/\bring-primary-500\b/);
            await expect(first).toBeInViewport();
            await button(nav, "Jump to bottom").click();
            await expect(last).toBeInViewport();
            await expect(first).not.toBeInViewport();
        });

        // The greeting row in `src/lib/ChatScreens/Chat.svelte` owns the exclusion toggle.
        await test.step("Persist the greeting exclusion on just the open chat", async () => {
            await button(nav, "Jump to top").click();
            await expect(firstMessage).toBeInViewport();
            await expect(toggle).toHaveAccessibleName("Exclude first message from prompts");
            await toggle.click();
            await expect(firstMessage).toHaveClass(/\bopacity-50\b/);
            await expect(page.getByText("Excluded from prompts", { exact: true })).toBeVisible();
            await settle(page);
            expect((await serverChat(client, chaId, chatId)).data?.firstMessageDisabled).toBe(true);
            await page.goto(`/chat/${chaId}/${otherChatId}`);
            await expect(toggle).toHaveAttribute("aria-pressed", "false", { timeout: 30_000 });
            await expect(firstMessage).toHaveText(greeting);
            await page.goto(chatPath);
            await page.reload();
            await button(nav, "Jump to top").click();
            await expect(toggle).toHaveAttribute("aria-pressed", "true");
            await expect(firstMessage).toHaveClass(/\bopacity-50\b/);
        });

        // Set the shortcut from `src/ts/setting/interactionSettingsData.ts` before typing in the composer.
        await test.step("Switch the desktop shortcut and observe the actual send", async () => {
            const setMode = async (mode: string) => {
                await page.goto("/settings/interaction");
                const shortcut = page.locator('[data-setting-id="acc.sendWithEnter"]').getByRole("combobox");
                await shortcut.selectOption(mode);
                await expect(shortcut).toHaveValue(mode);
                await settle(page);
                expect((await serverRecord(client, "ui")).data.sendKeyDesktop).toBe(mode);
                await page.goto(chatPath);
            };
            const composer = page.locator("textarea.text-input-area");
            await setMode("ctrlEnter");
            await composer.fill("Check the telescope.");
            await composer.press("End");
            await composer.press("Enter");
            await expect(composer).toHaveValue("Check the telescope.\n");
            expect((await serverChat(client, chaId, chatId)).data?.message).toHaveLength(messages.length);
            expect(provider.prompts).toEqual([]);

            await setMode("enter");
            await composer.fill("Check the telescope.");
            await composer.press("Enter");
            await expect(composer).toHaveValue("");
            await expect(
                page.locator(".default-chat-screen .chattext").getByText(mockReply, { exact: true }),
            ).toBeVisible({ timeout: 30_000 });
            const sent = await serverChat(client, chaId, chatId);
            expect(sent.data?.message.slice(-2)).toMatchObject([
                { role: "user", data: "Check the telescope." },
                { role: "char", data: mockReply },
            ]);
            expect(provider.prompts).toHaveLength(1);
            expect(JSON.stringify(provider.prompts[0])).toContain("Check the telescope.");
            expect(JSON.stringify(provider.prompts[0])).not.toContain(greeting);
        });
        expect(client.errors).toEqual([]);
    } finally {
        try {
            await provider.close();
        } finally {
            await restore(client, saved, { ids: [chaId] });
        }
    }
});

async function openPresetList(page: Page, kind: "Prompt" | "Model") {
    await page.goto(`/settings/${kind.toLowerCase()}`);
    const picker = page.getByText(`${kind} Preset`, { exact: true }).locator("..");
    await picker.getByRole("button").click();
    await expect(page.getByRole("heading", { name: `${kind} Presets`, exact: true })).toBeVisible();
}

test("Stage 5C: preset and plugin folders, character catalog and cross-character recent chats", async ({
    context,
    baseURL,
}) => {
    const client = await boot(context, baseURL!);
    const { page } = client;
    const [presets, modelPresets, personas, plugins, order] = await Promise.all([
        serverRecord<NamedPreset[]>(client, "presets"),
        serverRecord<ModelPreset[]>(client, "modelPresets"),
        serverRecord<RisuPersona[]>(client, "personas"),
        serverRecord<RisuPlugin[]>(client, "plugins"),
        serverRecord<string[]>(client, "characterOrder"),
    ]);
    const saved = await snapshot(client, [
        "ui",
        "presets",
        "presetFolders",
        "modelPresets",
        "modelPresetFolders",
        "plugins",
        "pluginFolders",
        "pluginStorage",
        "pluginPermissions",
        "characterOrder",
    ]);
    const suffix = randomUUID().slice(0, 8);
    const prompt = { ...presets.data[0], id: randomUUID(), name: `Filed prompt ${suffix}`, archived: false };
    const model = { ...modelPresets.data[0], id: randomUUID(), name: `Filed model ${suffix}` };
    const plugin = disabledPlugin(`FiledPlugin-${suffix}`);
    const alpha = { chaId: randomUUID(), name: `Alpha ${suffix}`, type: "character" };
    const zulu = { chaId: randomUUID(), name: `Zulu ${suffix}`, type: "character" };
    const duplicateName = `${alpha.name} Copy`;
    const binding = chatBindingFixture(modelPresets, presets, personas);
    const now = Date.now();
    const arc = (name: string, preview: string, ageHours: number): Chat => ({
        ...emptyChat(randomUUID(), binding),
        name,
        message: [{ chatId: randomUUID(), role: "char", data: preview, time: now - ageHours * 3_600_000 }],
    });
    const first = arc("Harbor visit", "The lantern is lit.", 4.25);
    const second = arc("Mountain visit", "The snow has melted.", 6.25);
    const recent = arc("Garden visit", "The blue orchids are blooming.", 2.25);

    try {
        await batch(client, {
            ops: [
                writeMain(saved, "ui", englishUi(saved.get("ui"))),
                writeMain(saved, "presets", [...presets.data, prompt]),
                writeMain(saved, "modelPresets", [...modelPresets.data, model]),
                writeMain(saved, "plugins", [...plugins.data, plugin]),
                writeMain(saved, "characterOrder", [...order.data, zulu.chaId, alpha.chaId]),
                ...[alpha, zulu].map((character) => ({
                    kind: "characters",
                    id: character.chaId,
                    baseRevision: null,
                    data: character,
                })),
            ],
            chats: [chatSeed(alpha.chaId, first), chatSeed(alpha.chaId, second), chatSeed(zulu.chaId, recent)],
        });

        const folders = [
            { kind: "presetFolders", name: "Writing", item: prompt, open: () => openPresetList(page, "Prompt") },
            { kind: "modelPresetFolders", name: "Providers", item: model, open: () => openPresetList(page, "Model") },
            {
                kind: "pluginFolders",
                name: "Utilities",
                item: { ...plugin, id: plugin.name },
                open: () => openPlugins(page),
            },
        ] as const;
        // Prompt and model folders use `src/lib/Setting/botpreset.svelte`. The plugin page has its own controls.
        for (const { kind, name, item, open } of folders) {
            await test.step(`Create and persist a folder for ${item.name}`, async () => {
                await open();
                const folderName = `${name} ${suffix}`;
                const folder = button(page, new RegExp(`^${folderName} `));
                const itemRow =
                    kind === "pluginFolders"
                        ? pluginRow(page, item.name)
                        : page
                              .locator("button.draggable-preset")
                              .filter({ has: page.getByText(item.name, { exact: true }) });
                await button(page, "New folder").click();
                await answerInput(page, "Folder name", folderName);
                await button(itemRow, "Move to folder").click();
                await expect(dialog(page).getByText("Move to which folder?", { exact: true })).toBeVisible();
                await button(dialog(page), folderName).click();
                await settle(page);
                const persisted = (await serverRecord<ItemFolder[]>(client, kind)).data;
                expect(persisted.find((entry) => entry.name === folderName)?.data).toEqual([item.id]);
                await page.reload();
                await open();
                await expect(folder).toHaveAttribute("aria-expanded", "true");
                await expect(itemRow).toBeVisible();
                await folder.click();
                await expect(itemRow).toHaveCount(0);
                await folder.click();
                await expect(itemRow).toBeVisible();
            });
        }

        // Apply the sort and favorites filters in `src/lib/Others/GridCatalog.svelte`.
        await test.step("Sort and filter characters, then duplicate through the context menu", async () => {
            await page.goto("/characters");
            await button(page, "Grid").click();
            const cards = page.getByRole("group", { name: new RegExp(`^(Alpha|Zulu) ${suffix}$`) });
            const alphaCard = page.getByRole("group", { name: alpha.name, exact: true });
            const zuluCard = page.getByRole("group", { name: zulu.name, exact: true });
            const sort = page.getByRole("combobox", { name: "Sort characters" });
            await sort.selectOption("default");
            await expect(cards).toHaveText([zulu.name, alpha.name]);
            await sort.selectOption("name");
            await expect(cards).toHaveText([alpha.name, zulu.name]);
            await button(alphaCard, `Favorite: ${alpha.name}`).click();
            await expect(button(alphaCard, `Unfavorite: ${alpha.name}`)).toHaveAttribute("aria-pressed", "true");
            await button(page, "Favorites only").click();
            await expect(alphaCard).toBeVisible();
            await expect(zuluCard).toHaveCount(0);
            await button(page, "Favorites only").click();
            await expect(zuluCard).toBeVisible();

            // `src/lib/Others/CharacterContextMenu.svelte` dispatches the duplicate action to `src/ts/characters.ts`.
            await button(alphaCard, `Character actions: ${alpha.name}`).click();
            const menu = page.getByRole("menu", { name: `Character actions: ${alpha.name}` });
            await menu.getByRole("menuitem", { name: "Duplicate Character", exact: true }).click();
            await expect(page.getByRole("group", { name: duplicateName, exact: true })).toBeVisible({
                timeout: 30_000,
            });
            await settle(page);
            expect((await serverRecord(client, "ui")).data.characterFavorites).toContain(alpha.chaId);
            const copies = (await characters(client)).filter(({ data }) => data.name === duplicateName);
            expect(copies).toHaveLength(1);
            const copyId = copies[0].id;
            expect(copyId).not.toBe(alpha.chaId);
            const copied = (await serverChatList(client, copyId)).chats;
            expect(copied.map(({ name }) => name)).toEqual([first.name, second.name]);
            for (const [index, original] of [first, second].entries()) {
                expect(copied[index].id).not.toBe(original.id);
                const copiedChat = (await serverChat(client, copyId, copied[index].id)).data!;
                expect(copiedChat.message).toMatchObject([{ role: "char", data: original.message[0].data }]);
                expect(copiedChat.message[0].chatId).not.toBe(original.message[0].chatId);
            }
        });

        // The Recent Chats tab mounts `src/lib/UI/RecentChatsList.svelte`.
        await test.step("See previews, relative times and status, then search and open a recent chat", async () => {
            await button(page, "Recent Chats").click();
            // Seed the tab-local notification through the completion handler, without starting another generation.
            await page.evaluate(
                async ({ chaId, chatId, messageId }) => {
                    const { noteJobDone } = await import("/src/ts/process/chatStatus.svelte.ts");
                    noteJobDone({ chaId, chatId }, { type: "done", epoch: "", revision: null, messageId });
                },
                { chaId: zulu.chaId, chatId: recent.id, messageId: recent.message[0].chatId },
            );
            const card = (chat: Chat) => page.locator(`[data-recent-chat="${chat.id}"]`);
            await expect(card(recent)).toContainText(recent.message[0].data);
            await expect(card(first)).toContainText(first.message[0].data);
            await expect(card(recent)).toContainText(`${zulu.name} · 2 hr. ago`);
            await expect(card(first)).toContainText(`${alpha.name} · 4 hr. ago`);
            await expect(card(recent).getByRole("status", { name: `New reply: ${recent.name}` })).toBeVisible();
            const search = page.getByPlaceholder("Search", { exact: true });
            await search.fill("blue orchids");
            await expect(card(first)).toHaveCount(0);
            await expect(page.locator("[data-recent-chat]")).toHaveCount(1);
            await card(recent).click();
            await expect(page).toHaveURL(atPath(`/chat/${zulu.chaId}/${recent.id}`));
            await expect(transcriptRow(page, recent.message[0].chatId!)).toContainText(recent.message[0].data);
        });
        expect(client.errors).toEqual([]);
    } finally {
        await restore(client, saved, { ids: [alpha.chaId, zulu.chaId], duplicateName });
    }
});
