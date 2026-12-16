import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { startProvider } from "./tests/provider";
import type { CustomModel, Message } from "../shared/database.ts";
import { createHypaV3Preset } from "../shared/hypaV3Presets.ts";
import { LLMFlags, LLMFormat, LLMTokenizer } from "../shared/llm.ts";
import type { HypaV3Preset } from "../shared/memory.ts";
import { normalizeModelPreset, normalizeModelProfile, normalizePreset } from "../shared/presets.ts";
import { prebuiltPresets } from "../shared/presetTemplates.ts";
import { SECTION_FIELDS } from "../shared/sections.ts";
import {
    CHARACTER_SECTION_SLOTS,
    MEMORY_HEALTH_ROUND_BYTES,
    STRUCTURED_MEMORY_LIMITS,
    memorySourceHashFields,
    memorySourceHashOf,
    type MemoryEvent,
    type MemoryFact,
    type MemoryPage,
    type MemorySection,
    type StructuredMemoryContentsAnswer,
    type StructuredMemoryFileRecords,
} from "../shared/structuredMemory.ts";
import { openCharacterChat } from "../util/playwright/stack.mjs";
import { expect, test, type Locator, type Page } from "./fixtures";
import { cleanupCharacter, restoreRecords, serverRecord, session, type BatchBody, type Session } from "./multiClient";

// Structured Memory layout, edits and reports against stored chat records.
// The panel reads through `src/ts/process/structuredMemory.svelte.ts`. We seed and verify the same
// records through `server/src/routes/structuredMemory.ts` backed by `server/src/data/memoryStore.ts`.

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
        const [ui, order, presets, personas, models, profiles, custom, memory, media, providers] = await Promise.all([
            serverRecord(s, "ui"),
            serverRecord<string[]>(s, "characterOrder"),
            serverRecord<{ id: string }[]>(s, "presets"),
            serverRecord<{ id: string }[]>(s, "personas"),
            serverRecord<{ id: string }[]>(s, "modelPresets"),
            serverRecord<unknown[]>(s, "modelProfiles"),
            serverRecord<CustomModel[]>(s, "customModels"),
            serverRecord<{ items: HypaV3Preset[]; selectedId: string }>(s, "hypaV3Presets"),
            serverRecord(s, "memoryTranslateMedia"),
            serverRecord(s, "providers"),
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
        const promptPreset = normalizePreset(
            {
                ...prebuiltPresets.OAI2,
                name: "Harbor prompt",
            },
            { id: randomUUID() },
        );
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
            ["presets", presets, [...presets.data, promptPreset]],
            ["modelPresets", models, [...models.data, preset]],
            ["modelProfiles", profiles, [...profiles.data, profile]],
            ["customModels", custom, [...custom.data, model]],
            ["hypaV3Presets", memory, { ...memory.data, items: [...memory.data.items, memoryPreset] }],
            ["memoryTranslateMedia", media, { ...media.data, hypaModel: "custom" }],
            ["providers", providers, { ...providers.data, useStreaming: false }],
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
                                promptPresetId: promptPreset.id,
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

test("memory pages scroll independently with a pinned header, narrow Back navigation and a short-viewport fallback", async ({
    context,
    baseURL,
}) => {
    const s = await session(context, baseURL!);
    const longPage = memoryPage("Archive 01", {
        type: "note",
        sections: [
            ...Array.from({ length: 12 }, (_, i) =>
                section(
                    `Ledger ${i + 1}`,
                    Array.from(
                        { length: 12 },
                        (_, line) => `Harbor entry ${i + 1}.${line + 1}: the tide and cargo were recorded.`,
                    ).join("\n"),
                ),
            ),
            section("End of archive", "The final harbor entry."),
        ],
    });
    const otherLongPage = memoryPage("Archive 30", {
        type: "note",
        sections: longPage.sections.map((entry) => ({ ...entry, body: `Second archive: ${entry.body}` })),
    });
    const pages = [
        longPage,
        ...Array.from({ length: 28 }, (_, i) =>
            memoryPage(`Archive ${String(i + 2).padStart(2, "0")}`, {
                type: "note",
                sections: [section("Notes", "A harbor record.")],
            }),
        ),
        otherLongPage,
    ];
    const events = Array.from({ length: 24 }, (_, i) => memoryEvent(`Harbor event ${i + 1}`, defaultMessages));
    const longPageFact: MemoryFact = {
        id: randomUUID(),
        fact: "Harbor tide ledger fact.",
        visibility: "common",
        subjectPageId: longPage.id,
        holders: [],
        quote: "",
        provenance: [],
        sources: [],
        locked: false,
        updatedAt: 1,
    };
    await withChat(s, { records: { pages, events, facts: [longPageFact] } }, async ({ page }) => {
        const defaultViewport = page.viewportSize()!;
        let panel = await openMemory(page);
        const root = page.locator("[data-memory-pages]");
        const container = panel.locator(':scope > div[tabindex="-1"]');
        const shell = panel.locator("[data-memory-two-pane]");
        const list = panel.locator("[data-memory-pane-list]");
        const body = panel.locator("[data-memory-pane-body]");
        const title = panel.locator("[data-memory-page-detail] h2");
        const row = (id: string) => panel.locator(`[data-memory-page="${id}"]`);
        const scrollTop = (element: Locator) => element.evaluate((node) => node.scrollTop);
        const scrollToEnd = (element: Locator) =>
            element.evaluate((node) => {
                node.scrollTop = node.scrollHeight;
            });
        const expectBounded = async (element: Locator) => {
            const outer = (await container.boundingBox())!;
            const inner = (await element.boundingBox())!;
            expect(inner.width).toBeGreaterThan(0);
            expect(inner.height).toBeGreaterThan(0);
            expect(inner.x).toBeGreaterThanOrEqual(outer.x - 1);
            expect(inner.y).toBeGreaterThanOrEqual(outer.y - 1);
            expect(inner.x + inner.width).toBeLessThanOrEqual(outer.x + outer.width + 1);
            expect(inner.y + inner.height).toBeLessThanOrEqual(outer.y + outer.height + 1);
        };
        const expectIndependentScrollers = async () => {
            await expect(shell).toBeVisible();
            await expectBounded(root);
            await expectBounded(shell);
            expect(await container.evaluate((node) => node.scrollHeight - node.clientHeight)).toBe(0);
        };

        const expectOtherPageAtTop = async () => {
            await expect(title).toHaveText(otherLongPage.title);
            await expect(body.getByText(otherLongPage.sections.at(-1)!.body, { exact: true })).toBeAttached();
            expect(await body.evaluate((node) => node.scrollHeight - node.clientHeight)).toBeGreaterThan(0);
            await expect.poll(() => scrollTop(body)).toBe(0);
        };
        const checkNewPage = async () => {
            await panel.locator("[data-memory-new-note]").click();
            const type = list.locator("[data-memory-new-note-type]");
            await expect(type).toBeFocused();
            await expect(type).toBeInViewport({ ratio: 1 });
            await list.locator("[data-memory-new-note-cancel]").click();
        };

        // `src/lib/Others/StructuredMemory/PagesTab.svelte` uses the independent scrollers in
        // `src/lib/Others/StructuredMemory/MemoryTwoPane.svelte` inside a fixed panel.
        await test.step("Pages fills the panel and its two panes scroll independently", async () => {
            await expectIndependentScrollers();
            await expect(row(pages.at(-1)!.id)).toBeAttached();
            await row(longPage.id).click();
            await expect(title).toHaveText(longPage.title);
            await expectIndependentScrollers();
            await expect(list).toBeVisible();
            await expect(body).toBeVisible();
            await expect(panel.locator("[data-memory-pane-back]")).toBeHidden();
            const ledger = body.locator('[data-memory-section="Ledger 1"]');
            const headingSize = await ledger
                .locator("h3")
                .evaluate((node) => parseFloat(getComputedStyle(node).fontSize));
            const paragraphSize = await ledger
                .locator("[data-memory-section-body] p")
                .evaluate((node) => parseFloat(getComputedStyle(node).fontSize));
            expect(headingSize).toBeGreaterThanOrEqual(paragraphSize);

            const factsJump = panel.locator('button[data-memory-page-jump="facts"]');
            const factsHeading = body.locator('[data-memory-page-part="facts"] [data-memory-page-facts] h3');
            await expect(factsHeading).not.toBeInViewport();
            const beforeJump = await scrollTop(body);
            await factsJump.click();
            await expect(factsHeading).toBeInViewport({ ratio: 1 });
            await expect(ledger).toBeVisible();
            expect(await scrollTop(body)).toBeGreaterThan(beforeJump);
            const headerBottom = await factsJump.evaluate(
                (button) => button.closest("nav")!.parentElement!.getBoundingClientRect().bottom,
            );
            const factsTop = (await factsHeading.boundingBox())!.y;
            expect(factsTop).toBeGreaterThanOrEqual(headerBottom);

            await scrollToEnd(body);
            const bodyPosition = await scrollTop(body);
            expect(bodyPosition).toBeGreaterThan(0);
            expect(await scrollTop(list)).toBe(0);
            for (const pinned of [
                title,
                panel.locator("[data-memory-page-type]"),
                panel.getByRole("button", { name: "Read", exact: true }),
                panel.getByRole("button", { name: "Manage", exact: true }),
                factsJump,
            ]) {
                await expect(pinned).toBeInViewport({ ratio: 1 });
                await expectBounded(pinned);
            }
            await scrollToEnd(list);
            expect(await scrollTop(list)).toBeGreaterThan(0);
            expect(await scrollTop(body)).toBe(bodyPosition);
            expect(await scrollTop(container)).toBe(0);
            await checkNewPage();
            expect(await scrollTop(body)).toBe(bodyPosition);
            await row(otherLongPage.id).click();
            await expectOtherPageAtTop();
        });

        await test.step("a narrow panel opens on the list and Back preserves the current row", async () => {
            await panel.locator("[data-memory-panel-close]").click();
            await expect(panel).toBeHidden();
            await page.setViewportSize({ width: 390, height: defaultViewport.height });
            await page.locator('[role="button"].sidebar-dark-animation').click();
            panel = await openMemory(page);
            await expectIndependentScrollers();
            await expect(shell).toHaveAttribute("data-pane", "list");
            await expect(list).toBeVisible();
            await expect(body).toBeAttached();
            await expect(body).toBeHidden();
            await row(longPage.id).click();
            await expect(title).toHaveText(longPage.title);
            await expect(shell).toHaveAttribute("data-pane", "detail");
            await expect(body).toBeVisible();
            await expect(list).toBeAttached();
            await expect(list).toBeHidden();
            const back = panel.locator("[data-memory-pane-back]");
            await expect(back).toBeInViewport({ ratio: 1 });
            expect((await back.boundingBox())!.y + (await back.boundingBox())!.height).toBeLessThanOrEqual(
                (await title.boundingBox())!.y,
            );
            await scrollToEnd(body);
            expect(await scrollTop(body)).toBeGreaterThan(0);
            await expect(title).toBeInViewport({ ratio: 1 });
            await expect(panel.getByRole("button", { name: "Read", exact: true })).toBeInViewport({ ratio: 1 });
            await expect(panel.getByRole("button", { name: "Manage", exact: true })).toBeInViewport({ ratio: 1 });
            await back.click();
            await expect(shell).toHaveAttribute("data-pane", "list");
            await expect(list).toBeVisible();
            await expect(body).toBeAttached();
            await expect(body).toBeHidden();
            await expect(row(longPage.id)).toHaveAttribute("aria-current", "true");
            await scrollToEnd(list);
            await checkNewPage();
            await row(otherLongPage.id).click();
            await expectOtherPageAtTop();
        });

        await test.step("a short viewport keeps the last row and page ending reachable", async () => {
            await page.setViewportSize({ width: 390, height: 360 });
            await expect
                .poll(() => container.evaluate((node) => node.scrollHeight - node.clientHeight))
                .toBeGreaterThan(0);
            expect((await shell.boundingBox())!.height).toBeGreaterThan((await container.boundingBox())!.height);
            await panel.locator("[data-memory-pane-back]").click();
            await scrollToEnd(list);
            await scrollToEnd(container);
            expect(await scrollTop(container)).toBeGreaterThan(0);
            await expect(row(pages.at(-1)!.id)).toBeInViewport({ ratio: 1 });
            await row(longPage.id).click();
            await expect(title).toHaveText(longPage.title);
            await scrollToEnd(body);
            await scrollToEnd(container);
            expect(await scrollTop(container)).toBeGreaterThan(0);
            const contentEnd = await body
                .locator(":scope > div")
                .evaluate((node) => node.getBoundingClientRect().bottom);
            const bounds = (await container.boundingBox())!;
            expect(contentEnd).toBeGreaterThan(bounds.y);
            expect(contentEnd).toBeLessThanOrEqual(bounds.y + bounds.height + 1);
            // Footer controls follow the last section; both the footer and that section must be reachable.
            const lastSection = body.getByText("The final harbor entry.", { exact: true });
            await lastSection.evaluate((node) => node.scrollIntoView({ block: "center" }));
            await expect(lastSection).toBeInViewport({ ratio: 1 });
        });

        // `src/lib/Others/StructuredMemory/TimelineTab.svelte` scrolls with the container in
        // `src/lib/Others/StructuredMemory/StructuredMemoryPanel.svelte`.
        await test.step("Timeline keeps using the panel container as its scroller", async () => {
            await page.setViewportSize(defaultViewport);
            await panel.getByRole("button", { name: "Timeline", exact: true }).click();
            const timeline = panel.locator("[data-memory-timeline]");
            await expect(timeline).toBeVisible();
            await expect(container.locator("[data-memory-timeline]")).toHaveCount(1);
            await expect(timeline.locator("[data-memory-event]").first()).toBeVisible();
            expect(await timeline.evaluate((node) => node.scrollHeight - node.clientHeight)).toBe(0);
            await expect
                .poll(() => container.evaluate((node) => node.scrollHeight - node.clientHeight))
                .toBeGreaterThan(0);
            await container.evaluate((node) => {
                node.scrollTop = 0;
            });
            const before = (await timeline.boundingBox())!.y;
            await scrollToEnd(container);
            const moved = await scrollTop(container);
            expect(moved).toBeGreaterThan(0);
            expect(before - (await timeline.boundingBox())!.y).toBeCloseTo(moved, 0);
            expect(await scrollTop(timeline)).toBe(0);
            await expect(timeline.locator("[data-memory-event]").last()).toBeInViewport({ ratio: 1 });
        });
    });
});

// The controls in `src/lib/Others/StructuredMemory/FactsTab.svelte` stay visible as the last person
// in `src/lib/Others/StructuredMemory/MemoryFactPeople.svelte` scrolls into view.
test("fact people and rows scroll independently while the filter, search and Add stay pinned", async ({
    context,
    baseURL,
}) => {
    const s = await session(context, baseURL!);
    const pages = Array.from({ length: 40 }, (_, i) => memoryPage(`Person ${i + 1}`, { type: "character" }));
    const facts: MemoryFact[] = pages.flatMap((person, i) =>
        Array.from({ length: 3 }, (_, n) => ({
            id: randomUUID(),
            fact: `Harbor fact ${i + 1}.${n + 1}: the tide charts belong to ${person.title}.`,
            visibility: n === 0 ? "secret" : "common",
            subjectPageId: person.id,
            holders: [],
            quote: "",
            provenance: [],
            sources: [],
            locked: false,
            updatedAt: i * 3 + n,
        })),
    );
    await withChat(s, { records: { pages, facts } }, async ({ page }) => {
        await page.setViewportSize({ width: 1280, height: 1000 });
        const panel = await openMemory(page);
        await panel.getByRole("button", { name: /^Facts & secrets(?: \(\d+\))?$/ }).click();
        await panel.locator("[data-memory-fact-filter] button", { hasText: /^All \(/ }).click();
        const list = panel.locator("[data-memory-pane-list]");
        const body = panel.locator("[data-memory-pane-body]");
        const container = panel.locator(':scope > div[tabindex="-1"]');
        const select = panel.locator("[data-memory-fact-person-select]");
        const barControls = [
            panel.locator("[data-memory-fact-filter]"),
            panel.getByPlaceholder("Search facts and quotes"),
            panel.locator("[data-memory-fact-add-open]"),
        ];
        const scrollTop = (locator: Locator) => locator.evaluate((node) => node.scrollTop);
        const scrollToEnd = (locator: Locator) =>
            locator.evaluate((node) => {
                node.scrollTop = node.scrollHeight;
            });
        const expectBarInViewport = async () => {
            for (const control of barControls) await expect(control).toBeInViewport({ ratio: 1 });
            expect(await scrollTop(container)).toBe(0);
        };
        // Add fact and New page share `src/lib/Others/StructuredMemory/focusNewMemoryForm.ts`.
        const checkAddFact = async () => {
            await panel.locator("[data-memory-fact-add-open]").click();
            const form = body.locator("[data-memory-fact-add]");
            await expect(form.locator("input")).toBeFocused();
            await expect(form.locator("input")).toBeInViewport({ ratio: 1 });
            await form.getByRole("button", { name: "Cancel" }).click();
        };
        await expect(body.locator("[data-memory-fact-item]")).toHaveCount(120);
        await expect(list).toBeVisible();
        await expect(select).toBeHidden();
        await expect(panel.locator("[data-memory-pane-back]")).toHaveCount(0);
        await expectBarInViewport();
        const barTop = (await barControls[0].boundingBox())!.y;
        await scrollToEnd(body);
        expect(await scrollTop(body)).toBeGreaterThan(0);
        expect(await scrollTop(list)).toBe(0);
        await expect(body.locator("[data-memory-fact-item]").last()).toBeInViewport({ ratio: 1 });
        await expectBarInViewport();
        const factPosition = await scrollTop(body);
        await scrollToEnd(list);
        expect(await scrollTop(list)).toBeGreaterThan(0);
        expect(await scrollTop(body)).toBe(factPosition);
        await expect(list.locator(`[data-memory-fact-person="${pages.at(-1)!.id}"]`)).toBeInViewport({ ratio: 1 });
        await expectBarInViewport();
        const peoplePosition = await scrollTop(list);
        await checkAddFact();
        expect(await scrollTop(list)).toBe(peoplePosition);
        await expectBarInViewport();
        expect((await barControls[0].boundingBox())!.y).toBe(barTop);

        await page.setViewportSize({ width: 390, height: 1000 });
        await expect(list).toBeHidden();
        await expect(select).toBeVisible();
        await expect(body).toBeVisible();
        await expect(panel.locator("[data-memory-pane-back]")).toHaveCount(0);
        await scrollToEnd(body);
        expect(await scrollTop(body)).toBeGreaterThan(0);
        await expect(body.locator("[data-memory-fact-item]").last()).toBeInViewport({ ratio: 1 });
        await expectBarInViewport();
        await expect(select).toBeInViewport({ ratio: 1 });
        await checkAddFact();
    });
});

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
        // The writer line ranks above the health line, which waits behind the status count.
        await panel.locator('[data-memory-status-more][aria-expanded="false"]').click();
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

// The export button in `src/lib/SideBars/OpenChatHeader.svelte` starts the HTML download
// through `src/ts/characters.ts`.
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

// Compare the title in `src/lib/Others/StructuredMemory/ThreadsTab.svelte` with the saved threads.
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
        const recentBytes = Buffer.byteLength(JSON.stringify(recent));
        expect(initial.trashBytes).toBe(Buffer.byteLength(JSON.stringify(old)) + recentBytes);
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
        await expect(size).toHaveText(sizeText(recentBytes));
        await expect(panel.locator(`[data-memory-trash-page="${old.id}"]`)).toHaveCount(0);
        await expect(panel.locator(`[data-memory-trash-page="${recent.id}"]`)).toBeVisible();
        expect(await trashIds()).toEqual([recent.id]);
        await confirmAction(empty, emptyQuestion, "YES");
        await expect(trash).toHaveCount(0);
        expect(await trashIds()).toEqual([]);
        await expect(panel.locator(`[data-memory-page="${live.id}"]`)).toBeVisible();
    });
});

// `src/lib/Others/StructuredMemory/PreviewTab.svelte` and `src/lib/ChatScreens/ContextMeter.svelte`
// both render `src/lib/Others/StructuredMemory/MemoryManifest.svelte` for different requests.
test("Preview, the context meter and Pages show selected and omitted sections from real memory reads", async ({
    context,
    baseURL,
}) => {
    const s = await session(context, baseURL!);
    let cold = true;
    let sends = 0;
    const embeddingCalls: string[][] = [];
    const provider = await startProvider(async (request, response) => {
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
    try {
        const other = memoryPage("Dorian", { type: "character" });
        const cast = memoryPage("Aster", {
            type: "character",
            sections: [
                section("identity", "Harbor lookout"),
                section("currentState", "On the night shift"),
                section("relationships", "- Dorian mistrusts the lamp keeper.\n- Dorian has another watch."),
            ],
            entries: [
                {
                    id: randomUUID(),
                    slot: "goals",
                    label: "Tide tables",
                    text: "Finish cataloguing the tide tables",
                    locked: false,
                    provenance: [],
                    sources: [],
                    updatedAt: 1,
                },
                {
                    id: randomUUID(),
                    slot: "inventory",
                    label: "Signal lens",
                    text: "Carries a signal lens",
                    locked: false,
                    provenance: [],
                    sources: [],
                    updatedAt: 1,
                },
            ],
        });
        const messages = [
            ...defaultMessages,
            { chatId: "u1", role: "user", data: "Aster, search signal." },
            { chatId: "a1", role: "char", data: "I am watching the tide." },
        ] satisfies Message[];
        const event = memoryEvent("Tide charts collected", defaultMessages);
        await withChat(
            s,
            {
                records: { pages: [cast, other], events: [event] },
                messages,
                provider: provider.origin,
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
                    await panel.locator("[data-memory-panel-tools]").click();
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
                await panel.getByRole("button", { name: "Manage", exact: true }).click();
                const slots = panel.locator("[data-memory-page-slots]");
                const summary = slots.locator("summary");
                await expect(summary).toHaveText(/^Latest send: \d+ sections? included, \d+ left out$/);
                await summary.click();
                await expect(slots.locator("[data-memory-slots-included]")).toBeVisible();
                await verifySlots(panel, false);
                expect(sends).toBe(2);
                expect(embeddingCalls.flat().some((entry) => entry.includes("signal lens"))).toBe(true);
            },
        );
    } finally {
        await provider.close();
    }
});
