import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import http from "node:http";
import type { CustomModel, Message } from "../shared/database.ts";
import { createHypaV3Preset } from "../shared/hypaV3Presets.ts";
import { LLMFlags, LLMFormat, LLMTokenizer } from "../shared/llm.ts";
import type { HypaV3Preset } from "../shared/memory.ts";
import { normalizeModelPreset, normalizeModelProfile } from "../shared/presets.ts";
import { SECTION_FIELDS } from "../shared/sections.ts";
import {
    CHARACTER_SECTION_SLOTS,
    MEMORY_HEALTH_ROUND_BYTES,
    STRUCTURED_MEMORY_LIMITS,
    memorySourceHashFields,
    memorySourceHashOf,
    type MemoryEvent,
    type MemoryPage,
    type MemorySection,
    type StructuredMemoryContentsAnswer,
    type StructuredMemoryFileRecords,
} from "../shared/structuredMemory.ts";
import { openCharacterChat } from "../util/playwright/stack.mjs";
import { expect, settle, test, type Locator, type Page } from "./fixtures";
import { cleanupCharacter, restoreRecords, serverRecord, session, type BatchBody, type Session } from "./multiClient";

const name = "Harbor archivist";
const defaultMessages: Message[] = [
    { chatId: "u0", role: "user", data: "The harbor files are ready." },
    { chatId: "a0", role: "char", data: "I will check the tide charts." },
];

function memoryPage(title: string, options: Partial<MemoryPage> = {}): MemoryPage {
    return {
        id: randomUUID(),
        type: "location",
        title,
        aliases: [],
        contextMode: "auto",
        sections: [],
        links: [],
        history: [],
        retrieval: { keywords: [] },
        ...options,
    };
}

function section(heading: string, body: string, locked = false): MemorySection {
    return { heading, body, locked, provenance: [], sources: [], updatedAt: 1 };
}

function memoryEvent(title: string, messages: Message[], options: Partial<MemoryEvent> = {}): MemoryEvent {
    return {
        id: randomUUID(),
        title,
        summary: title,
        sources: messages.map((message, index) => ({
            messageId: message.chatId!,
            index,
            hash: memorySourceHashOf(createHash("sha256").update(memorySourceHashFields(message, 3)).digest("hex"), 3),
        })),
        participants: [],
        storyTime: { text: "" },
        keyLines: [],
        stateChanges: [],
        knowledge: [],
        relationshipShifts: [],
        openThreads: { add: [], close: [], transitions: [] },
        writerRun: randomUUID(),
        status: "active",
        createdRevision: 1,
        ...options,
    };
}

async function batch(s: Session, body: BatchBody) {
    const response = await s.api("/api/resources/batch", { method: "POST", body: JSON.stringify(body) });
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    return response.body;
}

async function withChat(
    s: Session,
    options: {
        records: Partial<StructuredMemoryFileRecords>;
        messages?: Message[];
        language?: "en" | "ko";
        provider?: string;
        memorySettings?: Parameters<typeof createHypaV3Preset>[1];
    },
    check: (fixture: { page: Page; path: string; chaId: string; chatId: string }) => Promise<void>,
) {
    const chaId = randomUUID();
    const chatId = randomUUID();
    const path = `/api/memory/structured/${chaId}/${chatId}`;
    const { page } = s;
    page.setDefaultTimeout(20_000);
    const originals = new Map<string, unknown>();
    let originalEmbedding: { data: Record<string, unknown>; revision: string } | undefined;
    let created = false;
    try {
        await s.open();
        await settle(page);
        if (options.provider) {
            originalEmbedding = await page.evaluate(
                async (fields) => {
                    const { settings } = await import("/src/ts/storage/settingsViews.svelte.ts");
                    const { heldRecordRevision } = await import("/src/ts/storage/resourceSync.svelte.ts");
                    const { llmSecretSiblings } = await import("/shared/llmSecrets.ts");
                    const revision = heldRecordRevision("secrets", "main");
                    if (!revision) throw new Error("The secrets record did not load");
                    return { revision, data: llmSecretSiblings(settings.secrets, fields, "secrets") };
                },
                [...SECTION_FIELDS.secrets],
            );
        }
        await page.goto("/manifest.json");
        const [ui, order, presets, personas, models, profiles, custom, memory, media] = await Promise.all([
            serverRecord(s, "ui"),
            serverRecord<string[]>(s, "characterOrder"),
            serverRecord<{ id: string }[]>(s, "presets"),
            serverRecord<{ id: string }[]>(s, "personas"),
            serverRecord<{ id: string }[]>(s, "modelPresets"),
            serverRecord<unknown[]>(s, "modelProfiles"),
            serverRecord<CustomModel[]>(s, "customModels"),
            serverRecord<{ items: HypaV3Preset[]; selectedId: string }>(s, "hypaV3Presets"),
            serverRecord(s, "memoryTranslateMedia"),
        ]);
        s.setEpoch(ui.epoch);
        const model: CustomModel = {
            id: `xcustom:::${randomUUID()}`,
            name: "Harbor test provider",
            url: options.provider ? `${options.provider}/v1/chat/completions` : "",
            internalId: "harbor-archive",
            format: LLMFormat.OpenAICompatible,
            tokenizer: LLMTokenizer.tiktokenCl100kBase,
            flags: [LLMFlags.hasFullSystemPrompt],
            params: "",
        };
        const profile = normalizeModelProfile({ name: model.name, modelId: model.id, maxContext: 16_000 });
        const slot = { profileId: profile.id };
        const preset = normalizeModelPreset({ name: model.name, mainSlot: slot, subSlot: slot });
        const memoryPreset = createHypaV3Preset("Harbor memory", options.memorySettings);
        const settings = [
            [
                "ui",
                ui,
                {
                    ...ui.data,
                    didFirstSetup: true,
                    language: options.language ?? "en",
                    useLegacyGUI: true,
                    contextMeter: true,
                },
            ],
            ["modelPresets", models, [...models.data, preset]],
            ["modelProfiles", profiles, [...profiles.data, profile]],
            ["customModels", custom, [...custom.data, model]],
            ["hypaV3Presets", memory, { ...memory.data, items: [...memory.data.items, memoryPreset] }],
            ["memoryTranslateMedia", media, { ...media.data, hypaModel: "custom" }],
        ] as const;
        const answer = await batch(s, {
            ops: [
                ...settings.map(([kind, before, data]) => ({ kind, id: "main", baseRevision: before.revision, data })),
                ...(originalEmbedding
                    ? [
                          {
                              kind: "secrets",
                              id: "main",
                              baseRevision: originalEmbedding.revision,
                              data: {
                                  ...originalEmbedding.data,
                                  hypaCustomSettings: {
                                      url: `${options.provider}/v1/embeddings`,
                                      model: "harbor-vector",
                                  },
                              },
                          },
                      ]
                    : []),
                { kind: "characterOrder", id: "main", baseRevision: order.revision, data: [...order.data, chaId] },
                {
                    kind: "characters",
                    id: chaId,
                    baseRevision: null,
                    data: { chaId, name, type: "character", firstMessage: "" },
                },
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
                                name: "Harbor archive",
                                note: "",
                                localLore: [],
                                modelPresetId: preset.id,
                                promptPresetId: presets.data[0].id,
                                bindedPersona: personas.data[0].id,
                                memoryPresetId: memoryPreset.id,
                                memoryMode: "structuredMemory",
                                memoryEnabled: true,
                                firstMessageDisabled: true,
                                message: options.messages ?? defaultMessages,
                            },
                        },
                    ],
                },
            ],
        });
        created = true;
        for (const [kind, before] of settings) originals.set(kind, before.data);
        originals.set("characterOrder", order.data);
        if (originalEmbedding) {
            const revision = answer.results?.find(({ kind }) => kind === "secrets")?.revision;
            if (!revision) throw new Error("Missing embedding settings revision");
            originalEmbedding.revision = revision;
        }
        const restored = await s.api<{ restored: boolean }>(`${path}/restore`, {
            method: "POST",
            body: JSON.stringify({ pages: [], events: [], threads: [], ...options.records }),
        });
        expect(restored.status, JSON.stringify(restored.body)).toBe(200);
        expect(restored.body.restored).toBe(true);
        await s.open();
        if (options.language === "ko") {
            await page.goto(`/chat/${chaId}/${chatId}`);
        } else {
            await openCharacterChat(page, chaId);
        }
        await expect(page.locator("textarea.text-input-area")).toBeVisible();
        await check({ page, path, chaId, chatId });
        expect(s.errors).toEqual([]);
    } finally {
        try {
            await s.context.close();
        } finally {
            try {
                if (created) await cleanupCharacter(s, chaId);
            } finally {
                try {
                    if (created && originalEmbedding) {
                        // Only the readable siblings were changed. The server preserves stored keys.
                        await batch(s, {
                            ops: [
                                {
                                    kind: "secrets",
                                    id: "main",
                                    baseRevision: originalEmbedding.revision,
                                    data: originalEmbedding.data,
                                },
                            ],
                        });
                    }
                } finally {
                    await restoreRecords(s, originals);
                }
            }
        }
    }
}

async function openMemory(page: Page) {
    await page.locator("textarea.text-input-area ~ button:has(svg.lucide-menu)").click();
    await page.getByText("Structured Memory", { exact: true }).click();
    return page.getByRole("dialog", { name: "Structured Memory" });
}

async function contents(s: Session, path: string) {
    const result = await s.api<StructuredMemoryContentsAnswer>(path);
    expect(result.status, JSON.stringify(result.body).slice(0, 500)).toBe(200);
    return result.body;
}

test("oversize chats report health unavailable and still open Pages", async ({ context, baseURL }) => {
    const s = await session(context, baseURL!);
    const body = "항".repeat(STRUCTURED_MEMORY_LIMITS.sectionBodyChars);
    const sections = Array.from({ length: STRUCTURED_MEMORY_LIMITS.sectionsPerPage }, (_, i) =>
        section(`Archive section ${i + 1}`, body),
    );
    const bytesPerPage = Buffer.byteLength(body) * sections.length;
    const pages = Array.from({ length: Math.floor(MEMORY_HEALTH_ROUND_BYTES / bytesPerPage) + 1 }, (_, i) =>
        memoryPage(`Archive volume ${i + 1}`, { sections }),
    );
    await withChat(s, { records: { pages } }, async ({ page, path }) => {
        expect((await contents(s, path)).health).toBe("unavailable");
        const panel = await openMemory(page);
        await panel.getByRole("button", { name: "Threads", exact: true }).click();
        const warning = panel.locator("[data-memory-health-unavailable]");
        await expect(warning.getByRole("status")).toHaveText(
            "The health check is unavailable for this large chat. You can still inspect its pages.",
        );
        await warning.getByRole("button", { name: "View pages", exact: true }).click();
        await expect(panel).toHaveAttribute("data-memory-panel", "pages");
        await expect(panel.locator(`[data-memory-page="${pages[0].id}"]`)).toBeVisible();
    });
});

test("held-only updates explain both holds and Apply now reports no changes", async ({ context, baseURL }) => {
    const s = await session(context, baseURL!);
    const messages = [
        ...defaultMessages,
        { chatId: "u1", role: "user", data: "Is the dock open?" },
        { chatId: "a1", role: "char", data: "The dock is closed." },
    ] satisfies Message[];
    const gone = memoryPage("Trashed pier", { trashedAt: Date.now() });
    const locked = memoryPage("Dock keeper", {
        type: "character",
        sections: CHARACTER_SECTION_SLOTS.map((slot) => section(slot, "Keep the original entry.", true)),
    });
    const events = [
        memoryEvent("Pier arrival", messages.slice(0, 2), { pendingPatch: { targets: [{ pageId: gone.id }] } }),
        memoryEvent("Dock closure", messages, { pendingPatch: { targets: [{ pageId: locked.id }] } }),
    ];
    await withChat(s, { messages, records: { pages: [gone, locked], events } }, async ({ page, path }) => {
        const panel = await openMemory(page);
        const pending = panel.locator('[data-memory-pending-patches="2"]');
        await expect(pending).toContainText("0 events ready to apply · 2 events held");
        await expect(pending).toContainText("Updates are held on pages in the trash or with every section locked.");
        const apply = pending.getByRole("button", { name: "Apply now", exact: true });
        await expect(apply).toBeEnabled();
        await apply.click();
        await expect(
            page.getByRole("button", { name: "No page updates were applied: 1 refused.", exact: true }),
        ).toBeVisible();
        await expect(apply).toBeEnabled();
        expect((await contents(s, path)).pendingPatchStatus).toMatchObject({ actionable: 0, held: 2 });
    });
});

test("Korean HTML export downloads the transcript and shows the localized memory exclusion notice", async ({
    context,
    baseURL,
}) => {
    const s = await session(context, baseURL!);
    const privatePage = memoryPage("Internal tide ledger", { sections: [section("Private", "Excluded memory body")] });
    await withChat(s, { language: "ko", records: { pages: [privatePage] } }, async ({ page }) => {
        await page.locator("[data-open-chat-export]").click();
        await page.getByText("Export as HTML File", { exact: true }).click();
        await page.getByText("번역 안 함", { exact: true }).click();
        const download = page.waitForEvent("download");
        await page.getByText("페르소나 이름 포함", { exact: true }).click();
        const file = await download;
        expect(file.suggestedFilename()).toMatch(/\.html$/);
        const html = await readFile(await file.path(), "utf8");
        expect(html).toContain("<!DOCTYPE html>");
        expect(html).toContain(defaultMessages[1].data);
        expect(html).not.toContain(privatePage.title);
        expect(html).not.toContain(privatePage.sections[0].body);
        await expect(
            page.getByText(
                "HTML 파일에는 구조화 메모리 기록이 포함되지 않습니다. 기록을 보존하려면 JSON으로 내보내 주세요.",
                { exact: false },
            ),
        ).toBeVisible();
    });
});

test("thread rename saves on confirm and rolls back a duplicate title with an error", async ({ context, baseURL }) => {
    const s = await session(context, baseURL!);
    const thread = { id: randomUUID(), title: "Find the harbor key", state: "open", who: [] } as const;
    const other = { id: randomUUID(), title: "Find the ship", state: "open", who: [] } as const;
    await withChat(
        s,
        {
            records: {
                threads: [
                    { ...thread, who: [] },
                    { ...other, who: [] },
                ],
            },
        },
        async ({ page, path }) => {
            const panel = await openMemory(page);
            await panel.getByRole("button", { name: /^Threads(?: \(\d+\))?$/ }).click();
            await panel.getByRole("button", { name: new RegExp(thread.title), expanded: false }).click();
            const start = panel.locator("[data-memory-thread-rename]");
            const input = panel.locator("[data-memory-thread-rename-title] input");
            const confirm = panel.locator("[data-memory-thread-rename-save]");
            const renamed = "Find the lighthouse key";

            await start.click();
            await expect(input).toHaveValue(thread.title);
            await input.fill(renamed);
            const saved = page.waitForResponse((r) => r.url().endsWith(`${path}/edits`));
            await confirm.click();
            expect((await saved).status()).toBe(200);
            const renamedRow = panel.getByRole("button", { name: new RegExp(renamed), expanded: true });
            await expect(renamedRow).toBeVisible();
            await expect(input).toHaveCount(0);

            await start.click();
            await input.fill(other.title);
            const refused = page.waitForResponse((r) => r.url().endsWith(`${path}/edits`));
            await confirm.click();
            const refusal = await refused;
            expect(refusal.status()).toBe(400);
            expect(await refusal.json()).toMatchObject({ reason: "duplicateThreadTitle" });
            await expect(
                page.getByText("An unresolved thread already goes by that title.", { exact: true }),
            ).toBeVisible();
            await expect(input).toHaveValue(renamed);
            await expect(renamedRow).toBeVisible();
            expect((await contents(s, path)).threads).toEqual(
                expect.arrayContaining([
                    expect.objectContaining({ id: thread.id, title: renamed }),
                    expect.objectContaining({ id: other.id, title: other.title }),
                ]),
            );
        },
    );
});

test("trash count, size and confirmations distinguish pruning from emptying", async ({ context, baseURL }) => {
    const s = await session(context, baseURL!);
    const old = memoryPage("Old tide table", {
        trashedAt: Date.now() - 45 * 86_400_000,
        sections: [section("Tide", "A".repeat(2500))],
    });
    const recent = memoryPage("Recent manifest", {
        trashedAt: Date.now(),
        sections: [section("Crew", "B".repeat(1600))],
    });
    const live = memoryPage("Live map");
    await withChat(s, { records: { pages: [old, recent, live] } }, async ({ page, path }) => {
        const panel = await openMemory(page);
        const trash = panel.locator("[data-memory-trash-group]");
        const count = trash.locator("[data-memory-trash-count]");
        const size = trash.locator("[data-memory-trash-size]");
        const initial = await contents(s, path);
        const sizeText = (bytes: number) => `${(bytes / 1024).toFixed(1)} KiB`;
        await expect(count).toHaveText("2 pages");
        await expect(size).toHaveText(sizeText(initial.trashBytes));
        expect(initial.trashBytes).toBeGreaterThan(4100);
        const trashIds = async () => (await contents(s, path)).trash.map(({ id }) => id).sort();

        async function confirmAction(action: string, question: RegExp, answer: "YES" | "NO") {
            await trash.getByRole("button", { name: action, exact: true }).click();
            await expect(page.getByText(question)).toBeVisible();
            await page.getByRole("button", { name: answer, exact: true }).click();
        }
        const prune = "Prune older than 30 days";
        const empty = "Empty trash";
        const pruneQuestion = /Delete pages that have been in the trash for 30 days or more\?/;
        const emptyQuestion = /Empty the trash\?/;
        for (const [action, question] of [
            [prune, pruneQuestion],
            [empty, emptyQuestion],
        ] as const) {
            await confirmAction(action, question, "NO");
            expect(await trashIds()).toEqual([old.id, recent.id].sort());
            await expect(count).toHaveText("2 pages");
            await expect(size).toHaveText(sizeText(initial.trashBytes));
        }

        await confirmAction(prune, pruneQuestion, "YES");
        await expect(count).toHaveText("1 page");
        await expect(size).toHaveText(sizeText(initial.trash.find(({ id }) => id === recent.id)!.bytes));
        await expect(panel.locator(`[data-memory-trash-page="${old.id}"]`)).toHaveCount(0);
        await expect(panel.locator(`[data-memory-trash-page="${recent.id}"]`)).toBeVisible();
        expect(await trashIds()).toEqual([recent.id]);
        await confirmAction(empty, emptyQuestion, "YES");
        await expect(trash).toHaveCount(0);
        expect(await trashIds()).toEqual([]);
        await expect(panel.locator(`[data-memory-page="${live.id}"]`)).toBeVisible();
    });
});

test("Preview, the context meter and Pages show selected and omitted sections from real memory reads", async ({
    context,
    baseURL,
}) => {
    const s = await session(context, baseURL!);
    let cold = true;
    let sends = 0;
    const embeddingCalls: string[][] = [];
    const provider = http.createServer(async (request, response) => {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(chunk as Buffer);
        response.setHeader("content-type", "application/json");
        if (request.url === "/v1/embeddings") {
            const { input } = JSON.parse(Buffer.concat(chunks).toString()) as { input: string[] };
            embeddingCalls.push(input);
            if (cold) {
                response.writeHead(503);
                response.end(JSON.stringify({ error: "Fixture embeddings unavailable" }));
                return;
            }
            response.end(
                JSON.stringify({
                    data: input.map((entry) => ({
                        embedding: /signal lens|^Aster, search signal|^Archive reply|^I am watching the tide/i.test(
                            entry,
                        )
                            ? [1, 0]
                            : [0, 1],
                    })),
                }),
            );
            return;
        }
        sends++;
        response.end(
            JSON.stringify({ choices: [{ message: { role: "assistant", content: `Archive reply ${sends}` } }] }),
        );
    });
    await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
    try {
        const other = memoryPage("Dorian", { type: "character" });
        const cast = memoryPage("Aster", {
            type: "character",
            sections: [
                section("identity", "Harbor lookout"),
                section("currentState", "On the night shift"),
                section("relationships", "- Dorian mistrusts the lamp keeper.\n- Dorian has another watch."),
                section("goals", "Finish cataloguing the tide tables"),
                section("inventory", "Carries a signal lens"),
            ],
        });
        const messages = [
            ...defaultMessages,
            { chatId: "u1", role: "user", data: "Aster, search signal." },
            { chatId: "a1", role: "char", data: "I am watching the tide." },
        ] satisfies Message[];
        const event = memoryEvent("Tide charts collected", defaultMessages);
        const origin = `http://127.0.0.1:${(provider.address() as { port: number }).port}`;
        await withChat(
            s,
            {
                records: { pages: [cast, other], events: [event] },
                messages,
                provider: origin,
                memorySettings: {
                    embeddingRequestsPerMinute: 600,
                    structured: {
                        laneSplit: "manual",
                        laneTargets: { pages: 55, events: 30, flow: 0, threads: 0 },
                        cadence: "manual",
                        windowTurns: 1,
                    },
                },
            },
            async ({ page }) => {
                async function verifySlots(scope: Locator, unavailable: boolean) {
                    const slots = scope.locator(`[data-memory-manifest-slots="${cast.id}"], [data-memory-page-slots]`);
                    const included = slots.locator("[data-memory-slots-included]");
                    await expect(included).toContainText("Current state");
                    await expect(slots.locator('[data-memory-slot-omitted="condition"]')).toHaveText(
                        "Condition and stats: empty",
                    );
                    await expect(slots.locator('[data-memory-slot-omitted="relationships"]')).toHaveText(
                        "Relationships: filtered for this cast",
                    );
                    await expect(slots.locator('[data-memory-slot-omitted="goals"]')).toHaveText(
                        unavailable ? "Goals: embedding unavailable" : "Goals: not selected by similarity",
                    );
                    if (unavailable) {
                        await expect(slots.locator('[data-memory-slot-omitted="inventory"]')).toHaveText(
                            "Inventory: embedding unavailable",
                        );
                    } else {
                        await expect(included).toContainText("Inventory");
                        await expect(slots.locator('[data-memory-slot-omitted="inventory"]')).toHaveCount(0);
                    }
                }

                for (const unavailable of [true, false]) {
                    cold = unavailable;
                    const panel = await openMemory(page);
                    await panel.getByRole("button", { name: "Preview", exact: true }).click();
                    await panel.locator("[data-memory-preview-run]").click();
                    const preview = panel.locator("[data-memory-manifest]");
                    const status = unavailable ? "Closed: embeddings failed" : "No match above the opening threshold";
                    await expect(preview.locator("[data-memory-events-status]")).toContainText(status);
                    await verifySlots(preview, unavailable);
                    await panel.locator("[data-memory-panel-close]").click();

                    await page
                        .locator("textarea.text-input-area")
                        .fill(`Aster, search signal ${unavailable ? "at dusk" : "after dark"}.`);
                    await page.locator(".button-icon-send").click();
                    await expect(page.getByText(`Archive reply ${unavailable ? 1 : 2}`, { exact: true })).toBeVisible();
                    await page.locator("button.context-meter-chip").click();
                    const meter = page.locator(".context-meter-panel");
                    const manifest = meter.locator("[data-memory-manifest]");
                    await expect(manifest.locator("[data-memory-events-status]")).toContainText(status);
                    await verifySlots(manifest, unavailable);
                    await page.keyboard.press("Escape");
                }

                const panel = await openMemory(page);
                await panel.locator(`[data-memory-page="${cast.id}"]`).click();
                await expect(panel.locator("[data-memory-page-slots]")).toContainText(
                    "Latest send: section breakdown (stored sections)",
                );
                await verifySlots(panel, false);
                expect(sends).toBe(2);
                expect(embeddingCalls.flat().some((entry) => entry.includes("signal lens"))).toBe(true);
            },
        );
    } finally {
        await new Promise<void>((resolve) => provider.close(() => resolve()));
    }
});
