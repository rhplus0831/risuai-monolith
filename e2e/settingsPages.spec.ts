import { expect, settle, test, type Page } from "./fixtures";
import { openApp } from "../util/playwright/stack.mjs";
import { restoreRecords, serverRecord, session, type SharedRecords } from "./multiClient";

// Every settings page still loads and saves through the facade: the settings records are the source
// of truth and the settings views (`settingsViews.svelte.ts`) read and write them, so every
// settings page reads and binds through record wrappers. Each page and its named legacy GUI sections
// mount without a page error (a first visit may still save defaults); an edit made
// through the page's own controls (a section field bound with `bind:checked`, a nested section
// field bound with `bind:value`) is saved and survives a reload. The supporter page (77) is left
// out: it fetches from public services, which this context refuses.

/** The ops of every batch the page sends, as `kind`. */
function trackBatches(page: Page): string[][] {
    const batches: string[][] = [];
    page.on("request", (request) => {
        if (request.method() === "POST" && request.url().includes("/api/resources/batch")) {
            const body = JSON.parse(request.postData() ?? "{}") as { ops?: { kind: string }[] };
            batches.push((body.ops ?? []).map((op) => op.kind));
        }
    });
    return batches;
}

const openSettings = (page: Page, index: number) =>
    page.evaluate(async (menu) => {
        const stores = await import("/src/ts/stores.svelte.ts");
        stores.settingsOpen.set(true);
        stores.SettingsMenuIndex.set(menu);
    }, index);

/** A settings field by its root name, read through the views. */
const read = <T>(page: Page, field: string) =>
    page.evaluate(async (key) => {
        const { readSettingsRoot } = await import("/src/ts/storage/settingsViews.svelte.ts");
        return JSON.parse(JSON.stringify(readSettingsRoot(key) ?? null));
    }, field) as Promise<T>;

test("settings pages mount their controls, stay clean on a second visit, and save edits through the records", async ({
    context,
    baseURL,
}) => {
    test.setTimeout(300_000);
    const client = await session(context, baseURL!);
    await client.open();
    const { page, errors, blocked } = client;
    const ui = await serverRecord(client, "ui");
    client.setEpoch(ui.epoch);
    const originals: SharedRecords = new Map([
        ["ui", ui.data],
        ["presets", (await serverRecord(client, "presets")).data],
        ["memoryTranslateMedia", (await serverRecord(client, "memoryTranslateMedia")).data],
    ]);
    client.transports.length = 0;
    try {
        await page.evaluate(async () => {
            const { settings, activePreset } = await import("/src/ts/storage/settingsViews.svelte.ts");
            settings.ui.didFirstSetup = true;
            settings.ui.useLegacyGUI = true;
            // The prompt template page edits the selected prompt preset's template (the Prompt page turns it on).
            activePreset.promptTemplate = [
                { type: "plain", text: "Main prompt", role: "system", type2: "main" },
                { type: "chat", rangeStart: 0, rangeEnd: "end" },
            ] as any;
        });
        await settle(page);
        const batches = trackBatches(page);

        const content = page.locator(".rs-setting-cont-4");
        const heading = (name: string) => content.getByRole("heading", { name, exact: true });
        const setting = (id: string) => content.locator(`[data-setting-id="${id}"]`);
        // Check each page mounted by `src/lib/Setting/Settings.svelte` and the sections in
        // `src/lib/Setting/SettingsSections.svelte`. The three Model tabs share a heading,
        // so identify them by their own controls.
        const pages = [
            [
                1,
                content.getByText("Model Preset", { exact: true }),
                [
                    ["Additional Parameters", setting("acc.applyAdditionalParamsToAll")],
                    ["Advanced model behavior", setting("adv.retries")],
                    ["Custom Models", setting("adv.customModels")],
                ],
            ],
            [17, heading("Key bindings")],
            [
                18,
                content.locator("#model-profile-name"),
                [
                    ["Chat Formatting", setting("chatFormat.template")],
                    ["System Content Replacement", content.getByText("System Role Replacement", { exact: true })],
                    ["Custom Flags", content.getByText("Enable Custom Flags", { exact: true })],
                    ["Tools"],
                    ["Local network mode", content.getByText("Local network timeout (seconds)", { exact: true })],
                ],
            ],
            [
                16,
                heading("Prompt"),
                [
                    ["Bias"],
                    ["Prompt Template"],
                    ["Module Integration"],
                    ["Regex Script"],
                    ["Icon"],
                    ["Advanced prompt behavior", setting("adv.addPrompt")],
                ],
            ],
            [13, heading("Prompt Template")],
            [12, heading("Persona")],
            [2, heading("Memory"), [["Advanced Settings", content.getByText("Always Toggle On", { exact: true })]]],
            [19, heading("Image Generation")],
            [20, heading("Voice & Emotion")],
            [3, heading("Display & Audio"), [["Custom CSS", setting("display.customCSS")]]],
            [10, heading("Language")],
            [21, heading("Translation")],
            [24, heading("Input Hooks")],
            [26, heading("Request Rules")],
            [22, heading("Interaction")],
            [11, heading("Accessibility")],
            [14, heading("Modules")],
            [4, heading("Plugin")],
            [25, heading("Device Link")],
            [0, heading("Backups")],
            [
                23,
                heading("Storage"),
                [
                    ["Usage by owner", setting("storage.ownersPanel")],
                    ["Details", setting("storage.detailsPanel")],
                ],
            ],
            [15, content.getByRole("columnheader", { name: "Hotkey" })],
            [
                6,
                heading("Advanced Settings"),
                [
                    ["Developer & diagnostics", setting("adv.devTools")],
                    ["Legacy options", setting("display.useLegacyGUI")],
                ],
            ],
            [27, heading("Source code & credits")],
        ] as const;
        const visitAll = async () => {
            for (const [index, landmark, sections = []] of pages) {
                await openSettings(page, index);
                await expect(landmark, `settings menu ${index}`).toBeVisible();
                for (const [name, field] of sections) {
                    await content.getByRole("button", { name, expanded: false }).click({ timeout: 5_000 });
                    await expect(content.getByRole("button", { name, expanded: true })).toBeVisible();
                    // The registry's setting anchors use display: contents.
                    if (field) await expect(field, name).toBeAttached();
                }
                expect(errors, `settings menu ${index}`).toEqual([]);
            }
            await settle(page);
        };
        // The first visit may save defaults some pages fill in on mount (they always have); a second
        // visit reads everything again and writes nothing.
        await visitAll();
        batches.length = 0;
        await visitAll();
        expect(batches).toEqual([]);

        // `src/lib/Setting/Pages/InteractionSettings.svelte` binds the Swipe Regenerate checkbox
        // declared in `src/ts/setting/interactionSettingsData.ts`.
        const swipe = await read<boolean>(page, "swipe");
        await openSettings(page, 22);
        const label = await page.evaluate(async () => (await import("/src/lang/index.ts")).language.SwipeRegenerate);
        await content.getByText(label, { exact: true }).first().click();
        await settle(page);
        expect(await read<boolean>(page, "swipe")).toBe(!swipe);
        expect(batches.flat()).toEqual(["ui"]);

        batches.length = 0;
        await page.evaluate(async () => {
            const { settings } = await import("/src/ts/storage/settingsViews.svelte.ts");
            settings.memoryTranslateMedia.sdProvider = "novelai";
        });
        await settle(page);
        batches.length = 0;
        // The width input in `src/lib/Setting/Pages/ImageGenerationSettings.svelte` writes a nested value.
        const before = await read<{ width: number }>(page, "NAIImgConfig");
        await openSettings(page, 19);
        const width = content
            .locator('xpath=//span[normalize-space(.)="Width"]/following-sibling::*[1]/descendant-or-self::input')
            .first();
        await width.scrollIntoViewIfNeeded();
        await width.fill(String(before.width + 64));
        await settle(page);
        expect((await read<{ width: number }>(page, "NAIImgConfig")).width).toBe(before.width + 64);
        expect([...new Set(batches.flat())]).toEqual(["memoryTranslateMedia"]);

        await page.reload();
        await openApp(page, baseURL!);
        await settle(page);
        expect(await read<boolean>(page, "swipe")).toBe(!swipe);
        expect((await read<{ width: number }>(page, "NAIImgConfig")).width).toBe(before.width + 64);
        expect(errors).toEqual([]);
        expect(blocked.filter((href) => !/fonts\.g|cdn\.jsdelivr/.test(href))).toEqual([]);
    } finally {
        await page.close();
        await restoreRecords(client, originals);
        for (const [kind, data] of originals) {
            expect((await serverRecord(client, kind)).data).toEqual(data);
        }
        const writtenKinds = new Set(client.transports.flatMap(({ body }) => (body.ops ?? []).map(({ kind }) => kind)));
        expect(
            [...writtenKinds].filter((kind) => !originals.has(kind)),
            "Every edited record needs a restoration snapshot",
        ).toEqual([]);
    }
});
