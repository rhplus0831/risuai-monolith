import { randomUUID } from "node:crypto";
import { expect, settle, test as base, type Locator, type Page } from "./fixtures";
import { cleanupCharacter, restoreRecords, serverRecord, session, type Session } from "./multiClient";

type SecretRoute = `/api/${"secrets" | "llm-secrets"}/${string}`;
const firstValue = "e2e-auxiliary-original-3817";
const replacement = "e2e-auxiliary-replacement-6824";
const masked = (value: string) => `Set (…${value.slice(-4)})`;

function selectWith(page: Page, value: string) {
    return page.locator("select:visible").filter({ has: page.locator(`option[value="${value}"]`) });
}

function afterLabel(scope: Page | Locator, label: string) {
    return scope.getByText(label, { exact: true }).locator("xpath=following-sibling::*[1]");
}

async function setup(s: Session, originals: Map<string, unknown>) {
    await s.open();
    await s.page.goto("/manifest.json");
    const ui = await serverRecord(s, "ui");
    originals.set("ui", ui.data);
    s.setEpoch(ui.epoch);
    const result = await s.api("/api/resources/batch", {
        method: "POST",
        body: JSON.stringify({
            ops: [
                {
                    kind: "ui",
                    id: "main",
                    baseRevision: ui.revision,
                    data: { ...ui.data, didFirstSetup: true, language: "en", useLegacyGUI: true },
                },
            ],
        }),
    });
    expect(result.status, JSON.stringify(result.body)).toBe(200);
}

async function clearFixtureSecret(s: Session, route: SecretRoute, revision: string) {
    const put = (baseRevision: string) =>
        s.api<{ revision: string }>(route, {
            method: "PUT",
            body: JSON.stringify({ value: "", baseRevision }),
        });
    let response = await put(revision);
    if (response.status === 409 && response.body.revision) response = await put(response.body.revision);
    expect(response.status, route).toBe(200);
}

function editorActions(s: Session, touched: Map<SecretRoute, string>) {
    const { page } = s;
    async function exercise(
        route: SecretRoute,
        editor: Locator,
        {
            reopen = async () => {},
            reload = async () => {
                await page.reload({ waitUntil: "domcontentloaded" });
            },
        }: {
            reopen?: () => Promise<void>;
            reload?: (status: string) => Promise<void>;
        } = {},
    ) {
        const input = editor.locator('input[type="password"]');
        const state = (status: string) => editor.getByText(status, { exact: true });
        await expect(state("Not set")).toBeVisible();
        const revision = await page.evaluate(
            async (kind) => {
                const { heldRecordRevision } = await import("/src/ts/storage/resourceSync.svelte.ts");
                return heldRecordRevision(kind, "main");
            },
            route.startsWith("/api/secrets/") ? "secrets" : "llmSecrets",
        );
        if (!revision) throw new Error(`Missing revision for ${route}`);
        touched.set(route, revision);

        // Drive `src/lib/UI/GUI/SecretInput.svelte` through both writes. A masked label alone
        // would miss a failed save in `src/ts/storage/llmSecrets.svelte.ts`.
        const write = async (action: "Save" | "Replace" | "Clear", value: string) => {
            if (action !== "Clear") await input.fill(value);
            const written = page.waitForResponse(
                (response) => new URL(response.url()).pathname === route && response.request().method() === "PUT",
            );
            await editor.getByRole("button", { name: action, exact: true }).click();
            if (action === "Clear") await page.getByRole("button", { name: "YES", exact: true }).click();
            const response = await written;
            expect(response.status(), route).toBe(200);
            const body = await response.text();
            expect(body.includes(firstValue) || body.includes(replacement), route).toBe(false);
            await expect(input).toHaveValue("");
            await expect(state(value ? masked(value) : "Not set")).toBeVisible();
            await settle(page);
        };

        await write("Save", firstValue);
        await write("Replace", replacement);
        for (const [status, clear] of [
            [masked(replacement), true],
            ["Not set", false],
        ] as const) {
            await reload(status);
            await reopen();
            await expect(state(status)).toBeVisible({ timeout: 20_000 });
            await expect(input).toHaveValue("");
            if (clear) await write("Clear", "");
        }
        touched.delete(route);
    }

    // `src/lib/Setting/CredentialStatusLink.svelte` follows the owner registered in
    // `src/ts/setting/credentialLinks.ts` and focuses that editor.
    async function sharedKey(
        source: string,
        field: string,
        route: SecretRoute,
        editIn: RegExp,
        prepare?: () => Promise<void>,
    ) {
        const link = page.locator(`[data-credential-status="${field}"]`);
        const openSource = async () => {
            await page.goto(source, { waitUntil: "domcontentloaded" });
            await prepare?.();
        };
        const openOwner = async () => {
            await expect(link).toBeVisible({ timeout: 20_000 });
            await expect(link.locator('input[type="password"]')).toHaveCount(0);
            await link.getByRole("button", { name: editIn }).click();
            await expect(page.locator(`[data-credential="${field}"] input[type="password"]`)).toBeFocused();
        };
        await openSource();
        await openOwner();
        await exercise(route, page.locator(`[data-credential="${field}"]`), {
            reopen: openOwner,
            reload: async (status) => {
                await openSource();
                await expect(link.getByText(status, { exact: true })).toBeVisible({ timeout: 20_000 });
            },
        });
    }
    return { page, exercise, sharedKey };
}

// Each surface has its own document and restoration. Every field keeps its two reload checks.
const test = base.extend<{ editors: ReturnType<typeof editorActions> }>({
    editors: async ({ context, baseURL }, use) => {
        const s = await session(context, baseURL!);
        const { page } = s;
        page.setDefaultTimeout(20_000);
        const originals = new Map<string, unknown>();
        // The isolated stack starts with blank keys. Each editor checks that before it is changed so
        // failure cleanup can safely restore the blank value using the write-only route.
        const touched = new Map<SecretRoute, string>();
        const batches: string[] = [];
        page.on("request", (request) => {
            if (request.method() === "POST" && new URL(request.url()).pathname === "/api/resources/batch") {
                batches.push(request.postData() ?? "");
            }
        });
        try {
            await setup(s, originals);
            originals.set("memoryTranslateMedia", (await serverRecord(s, "memoryTranslateMedia")).data);
            await use(editorActions(s, touched));
            expect(batches.some((body) => body.includes(firstValue) || body.includes(replacement))).toBe(false);
            expect(s.errors).toEqual([]);
        } finally {
            try {
                await context.close();
            } finally {
                try {
                    // Both kinds use a record-wide revision, so clear the fields in sequence.
                    for (const [route, revision] of touched) await clearFixtureSecret(s, route, revision);
                } finally {
                    await restoreRecords(s, originals);
                }
            }
        }
    },
});

// `src/lib/Setting/Pages/VoiceSettings.svelte` mixes local fields with links to shared ones.
test("voice editors and the shared OpenAI link mask, replace and clear keys across reloads", async ({ editors }) => {
    const { page, exercise, sharedKey } = editors;
    await page.goto("/settings/voice");
    const voice = page.locator('[data-settings-section="voice.tts"]');
    for (const [label, field] of [
        ["ElevenLabs API key", "elevenLabKey"],
        ["Huggingface Key", "huggingfaceKey"],
        ["fish-speech API Key", "fishSpeechKey"],
    ] as const) {
        await test.step(`Voice · ${label}`, () => exercise(`/api/secrets/${field}`, afterLabel(voice, label)));
    }
    await test.step("Voice links to the shared OpenAI key", () =>
        sharedKey("/settings/voice", "openAIKey", "/api/llm-secrets/openAIKey", /API Keys/i));
});

// Switch providers in `src/lib/Setting/Pages/ImageGenerationSettings.svelte` to reach each editor.
test("image editors and shared NovelAI and Imagen links mask, replace and clear keys across reloads", async ({
    editors,
}) => {
    const { page, exercise, sharedKey } = editors;
    await page.goto("/settings/image-generation");
    const image = page.locator(".rs-setting-cont-4");
    const provider = selectWith(page, "stability");
    for (const [value, label, path] of [
        ["stability", "Stability API Key", "stabilityKey"],
        ["fal", "Fal.ai API Key", "falToken"],
        ["openai-compat", "API Key", "openaiCompatImage/key"],
        ["wavespeed", "API Key", "wavespeedImage/key"],
    ] as const) {
        await test.step(`Image generation · ${value}`, async () => {
            await provider.selectOption(value);
            await settle(page);
            await exercise(`/api/secrets/${path}`, afterLabel(image, label));
        });
    }
    await test.step("NovelAI TTS links to the masked Image Generation key even with a different provider", () =>
        sharedKey("/settings/voice", "NAIApiKey", "/api/secrets/NAIApiKey", /Image Generation.*Novel AI/i));
    await test.step("Imagen links to the shared Google key", () =>
        sharedKey(
            "/settings/image-generation",
            "google",
            "/api/llm-secrets/google/accessToken",
            /API Keys/i,
            async () => {
                await provider.selectOption("Imagen");
                await settle(page);
            },
        ));
});

// `src/lib/Setting/Pages/MemorySettings.svelte` and `src/lib/Playground/PlaygroundEmbedding.svelte`
// both edit the custom embedding field.
test("memory editors and the embedding playground mask, replace and clear keys across reloads", async ({ editors }) => {
    const { page, exercise, sharedKey } = editors;
    await page.goto("/settings/memory");
    const memory = page.locator(".rs-setting-cont-4");
    const embedding = selectWith(page, "openai3small");
    await test.step("Memory · Voyage and custom embedding keys", async () => {
        await embedding.selectOption("voyage4");
        await settle(page);
        await exercise("/api/secrets/voyageApiKey", afterLabel(memory, "Voyage API Key"));
        await embedding.selectOption("custom");
        await settle(page);
        await exercise("/api/secrets/hypaCustomSettings/key", afterLabel(memory, "Key/Password"));
    });
    await test.step("Embedding playground links to the shared OpenAI memory key", () =>
        sharedKey("/playground/embedding", "supaMemoryKey", "/api/llm-secrets/supaMemoryKey", /Memory/i, async () => {
            await embedding.selectOption("openai3small");
        }));
    await test.step("Embedding playground · custom key", async () => {
        await page.goto("/playground/embedding", { waitUntil: "domcontentloaded" });
        // A reload resets the local model. Reselect it in that same document.
        const chooseCustom = async () => {
            await embedding.selectOption("custom");
        };
        await chooseCustom();
        await exercise("/api/secrets/hypaCustomSettings/key", afterLabel(page, "Key/Password"), {
            reopen: chooseCustom,
        });
    });
});

// The provider-specific fields come from `src/ts/setting/translationSettingsData.ts`.
test("translation editors mask, replace and clear keys across reloads", async ({ editors }) => {
    const { page, exercise } = editors;
    await page.goto("/settings/translation");
    await page.locator('[data-setting-id="lang.translatorLang"] select').selectOption("ko");
    for (const [provider, id, path] of [
        ["deepl", "deeplKey", "deeplOptions/key"],
        ["deeplX", "deeplXToken", "deeplXOptions/token"],
    ] as const) {
        await test.step(`Translation · ${provider}`, async () => {
            await page.locator('[data-setting-id="lang.translatorType"] select').selectOption(provider);
            await settle(page);
            await exercise(`/api/secrets/${path}`, page.locator(`[data-setting-id="lang.${id}"]`));
        });
    }
});

// The TTS picker in `src/lib/SideBars/CharConfig.svelte` must reflect a deletion made
// in `src/lib/Setting/Pages/ApiKeysSettings.svelte`.
test("character OpenAI TTS offers the global key and reports its named key as missing after deletion", async ({
    context,
    baseURL,
}) => {
    const s = await session(context, baseURL!);
    const { page } = s;
    page.setDefaultTimeout(20_000);
    const originals = new Map<string, unknown>();
    const chaId = randomUUID();
    const keyId = randomUUID();
    const charName = "Voice credential character";
    const keyName = "Narration key";
    let created = false;
    try {
        await setup(s, originals);
        const credentials = await serverRecord(s, "credentials");
        const order = await serverRecord<string[]>(s, "characterOrder");
        const seeded = await s.api("/api/resources/batch", {
            method: "POST",
            body: JSON.stringify({
                ops: [
                    {
                        kind: "characters",
                        id: chaId,
                        baseRevision: null,
                        data: {
                            chaId,
                            name: charName,
                            type: "character",
                            ttsMode: "openai",
                            oaiTTSConfig: { enabled: true },
                        },
                    },
                    { kind: "characterOrder", id: "main", baseRevision: order.revision, data: [...order.data, chaId] },
                    {
                        kind: "credentials",
                        id: "main",
                        baseRevision: credentials.revision,
                        data: [...Object.values(credentials.data), { id: keyId, name: keyName, type: "openai" }],
                    },
                ],
            }),
        });
        expect(seeded.status, JSON.stringify(seeded.body)).toBe(200);
        created = true;
        originals.set("credentials", credentials.data);
        originals.set("characterOrder", order.data);
        await s.open();

        const openTts = async () => {
            await page.locator(`[data-char-id="${chaId}"]`).first().click();
            await page.getByRole("button", { name: "Character", exact: true }).click();
            await page.locator("button:visible:has(svg.lucide-volume-2)").click();
        };
        await openTts();
        const select = page.locator("select:visible").filter({
            has: page.locator('option:text-is("Use global OpenAI key")'),
        });
        await expect(select.locator('option[value=""]')).toBeEnabled();
        await expect(select).toHaveValue("");
        await select.selectOption({ label: keyName });
        await settle(page);

        await page.goto("/settings/api-keys");
        const row = page.locator(`[data-credential-id="${keyId}"]`);
        await row.locator("button[aria-expanded]").click();
        await row.getByRole("button", { name: "Delete key", exact: true }).click();
        await expect(page.getByText(`Character TTS: ${charName}`, { exact: false })).toBeVisible();
        await page.getByRole("button", { name: "YES", exact: true }).click();
        await expect(row).toHaveCount(0);
        await settle(page);

        await s.open();
        await openTts();
        const missing = select.locator(`option[value="${keyId}"]`);
        await expect(select).toHaveValue(keyId);
        await expect(missing).toHaveText("Missing key");
        await expect(missing).toBeDisabled();
        await expect(select.locator('option[value=""]')).toBeEnabled();
        await select.selectOption("");
        await expect(select).toHaveValue("");
        await settle(page);
        expect(s.errors).toEqual([]);
    } finally {
        try {
            await context.close();
        } finally {
            try {
                if (created) await cleanupCharacter(s, chaId);
            } finally {
                await restoreRecords(s, originals);
            }
        }
    }
});
