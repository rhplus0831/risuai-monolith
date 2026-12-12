import { expect, test, type Locator, type Page } from "./fixtures";
import { openApp } from "../util/playwright/stack.mjs";

// A numeric layer assertion alone cannot catch a stacking context trapping the editor.
async function expectTopAtOverlap(top: Locator, underneath: Locator) {
    const a = await top.boundingBox();
    const b = await underneath.boundingBox();
    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    const left = Math.max(a!.x, b!.x);
    const right = Math.min(a!.x + a!.width, b!.x + b!.width);
    const upper = Math.max(a!.y, b!.y);
    const lower = Math.min(a!.y + a!.height, b!.y + b!.height);
    expect(right).toBeGreaterThan(left);
    expect(lower).toBeGreaterThan(upper);
    const point = { x: (left + right) / 2, y: (upper + lower) / 2 };
    await expect
        .poll(() =>
            top.evaluate((element, point) => element.contains(document.elementFromPoint(point.x, point.y)), point),
        )
        .toBe(true);
    await expect(top).toBeVisible();
}

// Right-click the prompt in `src/lib/Setting/Pages/PromptPresetSettings.svelte` to open
// the editor through `src/lib/UI/GUI/TextAreaInput.svelte`.
async function openSettingsEditor(page: Page) {
    await page.evaluate(async () => {
        const { settings, editedPreset } = await import("/src/ts/storage/settingsViews.svelte.ts");
        const stores = await import("/src/ts/stores.svelte.ts");
        settings.ui.useLegacyGUI = true;
        editedPreset.promptTemplate = undefined;
        editedPreset.mainPrompt = "Settings editor base";
        stores.SettingsMenuIndex.set(stores.PROMPT_SETTINGS_MENU);
        stores.settingsOpen.set(true);
    });
    await expect
        .poll(() =>
            page.locator("textarea").evaluateAll((nodes) => {
                const field = nodes.find(
                    (node) => node instanceof HTMLTextAreaElement && node.value === "Settings editor base",
                );
                field?.setAttribute("data-test-settings-prompt", "");
                return Boolean(field);
            }),
        )
        .toBe(true);
    const field = page.locator("[data-test-settings-prompt]");
    await field.click({ button: "right" });
    await expect(page.locator("[data-popup-editor]")).toBeVisible();
    return field;
}

test.beforeEach(async ({ page, baseURL }) => {
    await openApp(page, baseURL!);
    await page.evaluate(async () => {
        const { settings } = await import("/src/ts/storage/settingsViews.svelte.ts");
        const { writePopupEditorMonaco } = await import("/src/ts/gui/popupEditorMode.ts");
        settings.ui.didFirstSetup = true;
        settings.ui.longPressToPopupEditor = true;
        writePopupEditorMonaco(false);
    });
});

test("a popup opened inside HypaV2 paints above its parent and Escape returns focus to the parent field", async ({
    page,
}) => {
    await page.evaluate(async () => {
        const { createNewCharacter, changeChar } = await import("/src/ts/characters.ts");
        const { chatList, selectChat, setChatMeta } = await import("/src/ts/storage/chatStore.svelte.ts");
        const { showHypaV2Alert } = await import("/src/ts/alert.ts");
        const chaId = createNewCharacter();
        await changeChar(chaId);
        const chatId = chatList(chaId)[0].id;
        selectChat(chaId, chatId);
        setChatMeta(
            { chaId, chatId },
            { hypaV2Data: { lastMainChunkID: 1, mainChunks: [], chunks: [{ mainChunkID: 1, text: "Memory chunk" }] } },
        );
        showHypaV2Alert();
    });
    // `src/lib/Others/AlertComp.svelte` must remain underneath the field's popup editor.
    const alert = page.locator("[data-alert-dialog]");
    const field = alert.locator("textarea").first();
    await expect(field).toHaveValue("Memory chunk");
    await field.click({ button: "right" });
    const popup = page.locator("[data-popup-editor]");
    await expect(popup).toBeVisible();
    await expectTopAtOverlap(popup, alert);
    await expect(popup).toHaveCSS("z-index", "1101");
    await expect(alert).toHaveCSS("z-index", "1100");
    await page.keyboard.press("Escape");
    await expect(popup).toHaveCount(0);
    await expect(alert).toBeVisible();
    await expect(field).toBeFocused();
});

test("a visible alert above an ordinary popup wins pointer hits and Escape returns focus to the popup", async ({
    page,
}) => {
    await openSettingsEditor(page);
    const popup = page.locator("[data-popup-editor]");
    const field = popup.locator("textarea");
    await field.focus();
    await page.evaluate(async () => (await import("/src/ts/alert.ts")).alertNormal("Notice above editor"));
    const alert = page.locator("[data-alert-dialog]");
    await expect(alert).toBeVisible();
    await expectTopAtOverlap(alert, popup);
    await expect(alert).toHaveCSS("z-index", "1102");
    await page.keyboard.press("Escape");
    await expect(alert).toHaveCount(0);
    await expect(popup).toBeVisible();
    await expect(field).toBeFocused();
});

// `src/ts/hotkey.ts` routes Escape to the top layer chosen by `src/ts/gui/dialogLayers.ts`.
test("Escape from Preview closes only the popup and a held repeat leaves Settings open", async ({ page }) => {
    await openSettingsEditor(page);
    const popup = page.locator("[data-popup-editor]");
    const preview = popup.getByRole("button", { name: "Preview", exact: true });
    await preview.click();
    await expect(popup.getByRole("button", { name: "Edit", exact: true })).toBeFocused();
    await page.keyboard.down("Escape");
    await expect(popup).toHaveCount(0);
    await page.keyboard.down("Escape");
    await page.keyboard.up("Escape");
    await expect
        .poll(() =>
            page.evaluate(async () => {
                const { settingsOpen } = await import("/src/ts/stores.svelte.ts");
                let open = false;
                settingsOpen.subscribe((value: boolean) => {
                    open = value;
                })();
                return open;
            }),
        )
        .toBe(true);
    await expect
        .poll(() => page.evaluate(() => (document.activeElement as HTMLTextAreaElement)?.value))
        .toBe("Settings editor base");
});

// `src/lib/Others/PopupEditor.svelte` uses `src/ts/gui/backdropDismiss.ts` to distinguish
// a backdrop click from the end of a drag.
test("a press started in the text and released over the backdrop keeps the popup open; a backdrop press closes it", async ({
    page,
}) => {
    await openSettingsEditor(page);
    const popup = page.locator("[data-popup-editor]");
    const field = popup.locator("textarea");
    const text = (await field.boundingBox())!;
    const panel = (await popup.getByRole("dialog").boundingBox())!;
    const outside = { x: panel.x / 2, y: text.y + 10 };
    // As when a text selection is dragged out: the browser sends the click to the backdrop, the common ancestor of the
    // textarea and the release.
    await page.mouse.move(text.x + 40, text.y + 10);
    await page.mouse.down();
    await page.mouse.move(outside.x, outside.y, { steps: 5 });
    await page.mouse.up();
    await expect(popup).toBeVisible();
    await page.mouse.click(outside.x, outside.y);
    await expect(popup).toHaveCount(0);
});
