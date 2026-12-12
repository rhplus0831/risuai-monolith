// The first /api/test_auth request can precede the password prompt. Wait for the loaded sidebar
// or chat in this document, including after an app-initiated reload.
export async function waitForApp(page, password) {
    const ready = page
        .locator("button:has(svg.lucide-settings), button:has(svg.lucide-list), textarea.input-text")
        .or(page.getByText("Welcome to RisuAI!", { exact: true }))
        .filter({ visible: true })
        .first();
    const prompt = page.locator("#alert-input[data-plugin-secret]");
    await ready.or(prompt).first().waitFor({ timeout: 120_000 });
    if (await prompt.isVisible()) {
        await prompt.fill(password);
        await page.getByRole("button", { name: "OK", exact: true }).first().click();
    }
    await ready.waitFor({ timeout: 120_000 });
}
