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

// First boot saves the browser defaults. Seed against its committed revision so the app's save
// cannot collide with the raw batch.
export async function readInitialUi(api) {
    for (const until = Date.now() + 30_000; Date.now() < until;) {
        const { status, body } = await api("/api/resources/ui/main");
        if (status !== 200) throw new Error(`Could not read initial UI settings (HTTP ${status})`);
        if (body.data.didFirstSetup) return body;
        await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error("The app did not save its first-boot defaults");
}

// A reload can hydrate the same text. Keep a handle to the observing document across the write.
// Playwright disposes it on document replacement, while selection and history updates preserve it.
export async function watchDocument(page) {
    const original = await page.evaluateHandle(() => document);
    return () => original.evaluate((before) => before === document).catch(() => false);
}

// Leave the provider on the first chunk until the test has observed the running job.
// The driver also releases it in finally if that observation fails.
export function pausedReply(first, rest) {
    const { promise, resolve } = Promise.withResolvers();
    return { chunks: [first, rest], paused: promise, release: resolve };
}

export async function streamReply(response, { chunks, delayMs, paused }) {
    response.writeHead(200, { "content-type": "text/event-stream" });
    for (const chunk of chunks) {
        if (response.destroyed) return;
        response.write(`data: ${JSON.stringify({ choices: [{ delta: { content: chunk } }] })}\n\n`);
        if (paused) await paused;
        else await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
    response.end("data: [DONE]\n\n");
}
