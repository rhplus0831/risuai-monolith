import { createHash, randomUUID } from "node:crypto";
import http from "node:http";
import type { CustomModel, Message } from "../shared/database.ts";
import { createHypaV3Preset } from "../shared/hypaV3Presets.ts";
import type { GenerationCommand } from "../shared/jobs.ts";
import { LLMFlags, LLMFormat, LLMTokenizer } from "../shared/llm.ts";
import type { HypaV3Preset } from "../shared/memory.ts";
import { normalizeModelPreset, normalizeModelProfile } from "../shared/presets.ts";
import type {
    MemoryEvent,
    MemoryPage,
    MemoryThread,
    StructuredMemoryChaptersAnswer,
    StructuredMemoryContentsAnswer,
    StructuredMemoryPackageRound,
    StructuredMemoryRunDetail,
    StructuredMemoryRunsRound,
} from "../shared/structuredMemory.ts";
import { memorySourceHashFields, memorySourceHashOf } from "../shared/structuredMemory.ts";
import { openCharacterChat } from "../util/playwright/stack.mjs";
import { expect, settle, test, type Locator, type Page } from "./fixtures";
import { serverRecord, session, type BatchBody, type Session } from "./multiClient";

// Structured Memory Log shows saved runs and links to their records.
// Compare the UI's reads through `src/ts/process/structuredMemory.svelte.ts` with direct responses
// from `server/src/routes/structuredMemory.ts` backed by `server/src/data/memoryStore.ts`.

test.use({ locale: "en-US" });

const ref = { chaId: randomUUID(), chatId: randomUUID() };
const memoryPath = `/api/memory/structured/${ref.chaId}/${ref.chatId}`;
const modelName = "Harbor recorder";
const rawIdentifier = /\b[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\b|xcustom:::/i;
const rawAnswer = "<strong data-raw-model-markup>Unparsed response</strong> " + "harbor".repeat(100);
const heading = "overview";
const updatedBody = "The harbor gate closes at dusk.";
const eventTitle = "The dusk crossing";
const chapter = { title: "The first crossings", synopsis: "The crew surveyed the harbor." };
const reviewReason = "The ferry has already sailed.";

function location(title: string): MemoryPage {
    return {
        id: randomUUID(),
        type: "location",
        title,
        aliases: [],
        sections: [],
        contextMode: "auto",
        links: [],
        history: [],
    };
}

const harbor = location("North Harbor");
const quay = location("South Quay");
const landing = location("Old Landing");
const mira = { ...location("Mira"), type: "character" } satisfies MemoryPage;
const ren = { ...location("Ren"), type: "character" } satisfies MemoryPage;
const ended = {
    id: randomUUID(),
    title: "Recover the harbor key",
    state: "open",
    who: [harbor.id],
} satisfies MemoryThread;
const otherEnded = { id: randomUUID(), title: "Find the lantern", state: "cancelled", who: [] } satisfies MemoryThread;
const openThread = { id: randomUUID(), title: "Find the ferry", state: "open", who: [] } satisfies MemoryThread;

const earlierMessages: Message[] = Array.from({ length: 24 }, (_, i) => ({
    chatId: `earlier-${i}`,
    role: i % 2 ? "char" : "user",
    data: `The harbor survey continued at marker ${i + 1}.`,
}));
const messages: Message[] = [
    ...earlierMessages,
    { chatId: "u0", role: "user", data: "Let's inspect the quay." },
    { chatId: "a0", role: "char", data: "We reach the quay." },
    { chatId: "u1", role: "user", data: "When does the harbor gate close?" },
    { chatId: "a1", role: "char", data: updatedBody },
    { chatId: "u2", role: "user", data: "Can we take the ferry?" },
    { chatId: "a2", role: "char", data: "It's already gone." },
];

const analysis = {
    title: eventTitle,
    summary: updatedBody,
    participants: [mira.id, harbor.id, landing.id],
    storyTime: { text: "" },
    keyLines: [],
    stateChanges: [
        { pageId: harbor.id, section: "currentState", before: "Open", after: "Closed at dusk", quote: updatedBody },
    ],
    knowledge: [{ pageId: harbor.id, fact: updatedBody, quote: updatedBody, stance: "knows", knowers: [mira.id] }],
    relationshipShifts: [{ from: mira.id, to: ren.id, direction: "trust grew", note: "Mira shared the schedule." }],
    openThreads: { add: [], close: [ended.id, otherEnded.id], transitions: [] },
};

function recordedTurn(title: string, start: number): Omit<MemoryEvent, "createdRevision"> {
    return {
        id: randomUUID(),
        title,
        summary: messages[start + 1].data,
        participants: [quay.id],
        storyTime: { text: "" },
        keyLines: [],
        stateChanges: [],
        knowledge: [],
        relationshipShifts: [],
        openThreads: { add: [], close: [], transitions: [] },
        writerRun: randomUUID(),
        status: "active",
        sources: messages.slice(start, start + 2).map((message, offset) => ({
            messageId: message.chatId!,
            index: start + offset,
            hash: memorySourceHashOf(createHash("sha256").update(memorySourceHashFields(message, 3)).digest("hex"), 3),
        })),
    };
}

const earlierEvents = Array.from({ length: earlierMessages.length / 2 }, (_, i) =>
    recordedTurn(`Survey leg ${i + 1}`, i * 2),
);
const pending = {
    ...recordedTurn("Arrival at the quay", earlierMessages.length),
    pendingPatch: { targets: [{ pageId: quay.id, reason: "The party reached the quay." }] },
} satisfies Omit<MemoryEvent, "createdRevision">;

async function batch(s: Session, body: BatchBody) {
    const result = await s.api("/api/resources/batch", { method: "POST", body: JSON.stringify(body) });
    expect(result.status, JSON.stringify(result.body)).toBe(200);
}

async function seed(s: Session, providerUrl: string, originals: Map<string, unknown>) {
    const [ui, order, models, profiles, custom, memory, prompts, personas] = await Promise.all([
        serverRecord(s, "ui"),
        serverRecord<string[]>(s, "characterOrder"),
        serverRecord<{ id: string }[]>(s, "modelPresets"),
        serverRecord<unknown[]>(s, "modelProfiles"),
        serverRecord<CustomModel[]>(s, "customModels"),
        serverRecord<{ items: HypaV3Preset[]; selectedId: string }>(s, "hypaV3Presets"),
        serverRecord<{ id: string }[]>(s, "presets"),
        serverRecord<{ id: string }[]>(s, "personas"),
    ]);
    s.setEpoch(ui.epoch);
    const model: CustomModel = {
        id: `xcustom:::${randomUUID()}`,
        name: modelName,
        url: providerUrl,
        internalId: "harbor-mock",
        format: LLMFormat.OpenAICompatible,
        tokenizer: LLMTokenizer.tiktokenCl100kBase,
        flags: [LLMFlags.hasFullSystemPrompt],
        params: "",
    };
    const profile = normalizeModelProfile({ name: modelName, modelId: model.id, maxContext: 16_000 });
    const slot = { profileId: profile.id };
    const preset = normalizeModelPreset({ name: modelName, mainSlot: slot, subSlot: slot });
    const memoryPreset = createHypaV3Preset(modelName, {
        summarizationRequestsPerMinute: 600,
        structured: {
            laneSplit: "manual",
            laneTargets: { pages: 0, events: 0 },
            patchBatchEvents: 3,
            patchFlushImportant: false,
            eventsPerGroup: 4,
        },
    });
    const settings = [
        ["ui", ui, { ...ui.data, didFirstSetup: true, language: "en", useLegacyGUI: true }],
        ["characterOrder", order, [...order.data, ref.chaId]],
        ["modelPresets", models, [...models.data, preset]],
        ["modelProfiles", profiles, [...profiles.data, profile]],
        ["customModels", custom, [...custom.data, model]],
        ["hypaV3Presets", memory, { ...memory.data, items: [...memory.data.items, memoryPreset] }],
    ] as const;
    await batch(s, {
        ops: [
            ...settings.map(([kind, previous, data]) => ({ kind, id: "main", baseRevision: previous.revision, data })),
            {
                kind: "characters",
                id: ref.chaId,
                baseRevision: null,
                data: { chaId: ref.chaId, type: "character", name: "Harbor guide", firstMessage: "" },
            },
        ],
        chats: [
            {
                characterId: ref.chaId,
                chatId: ref.chatId,
                baseRevision: null,
                ops: [
                    {
                        op: "create",
                        chat: {
                            id: ref.chatId,
                            name: "Harbor Log",
                            note: "",
                            localLore: [],
                            modelPresetId: preset.id,
                            promptPresetId: prompts.data[0].id,
                            bindedPersona: personas.data[0].id,
                            memoryPresetId: memoryPreset.id,
                            memoryMode: "structuredMemory",
                            memoryEnabled: true,
                            message: messages,
                        },
                    },
                ],
            },
        ],
    });
    for (const [kind, { data }] of settings) originals.set(kind, data);

    const restored = await s.api<{ restored: boolean }>(`${memoryPath}/restore`, {
        method: "POST",
        body: JSON.stringify({
            pages: [harbor, quay, landing, mira, ren],
            threads: [ended, otherEnded, openThread],
            events: [...earlierEvents, pending],
        }),
    });
    expect(restored.status, JSON.stringify(restored.body)).toBe(200);
    expect(restored.body.restored).toBe(true);
    return model.id;
}

type LogCommand = Extract<GenerationCommand, { type: "memoryRecord" }>;

async function runMemory(page: Page, command: LogCommand) {
    return page.evaluate(
        async ({ ref, command }) => {
            const { selectedCharacter } = await import("/src/ts/storage/characterStore.svelte.ts");
            const { runServerJob } = await import("/src/ts/process/serverCommands.ts");
            const owner = selectedCharacter();
            if (owner?.chaId !== ref.chaId) throw new Error("The seeded character did not load");
            const reports: NonNullable<Parameters<typeof runServerJob>[2]["reports"]> = [];
            const result = await runServerJob(
                ref,
                {
                    kind: "command",
                    command,
                    label: command.type,
                },
                { reports },
            );
            return { terminal: result.terminal, reports };
        },
        { ref, command },
    );
}

test("Structured Memory Log summarizes and filters runs, opens linked records, and fits on mobile", async ({
    context,
    baseURL,
}) => {
    const answers = [
        JSON.stringify({ ...analysis, pageCandidates: [{ targetId: harbor.id, reason: "Gate hours", confidence: 1 }] }),
        JSON.stringify({
            patches: [
                { pageId: quay.id, heading: "currentState", op: "upsert", body: "We reach the quay." },
                { pageId: harbor.id, heading, op: "upsert", body: updatedBody },
            ],
        }),
        JSON.stringify(chapter),
        JSON.stringify({ reviews: [{ threadId: openThread.id, verdict: "done", reason: reviewReason }] }),
        rawAnswer,
    ];
    const requests: string[] = [];
    const provider = http.createServer(async (request, response) => {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(chunk as Buffer);
        const { model } = JSON.parse(Buffer.concat(chunks).toString()) as { model: string };
        requests.push(model);
        const answer = answers.shift();
        response.writeHead(answer === undefined ? 500 : 200, { "content-type": "application/json" });
        response.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: answer } }] }));
    });
    const originals = new Map<string, unknown>();
    const s = await session(context, baseURL!);
    const { page } = s;
    page.setDefaultTimeout(20_000);
    await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
    try {
        await s.open();
        await settle(page);
        // Unload the app before seeding and keep the session's init scripts on localhost.
        await page.goto("/manifest.json");
        const url = `http://127.0.0.1:${(provider.address() as { port: number }).port}/v1/chat/completions`;
        const modelId = await seed(s, url, originals);
        await s.open();
        await openCharacterChat(page, ref.chaId);
        await expect(page.locator('.risu-chat[data-chat-id="a2"]')).toBeVisible();

        const chatMenu = page.locator("textarea.text-input-area ~ button:has(svg.lucide-menu)");
        const readRuns = async () => {
            const answer = await s.api<StructuredMemoryRunsRound>(`${memoryPath}/runs`);
            expect(answer.status, JSON.stringify(answer.body)).toBe(200);
            return answer.body.runs;
        };
        async function waitForRun(count: number, kind: string, result = "recorded") {
            await expect
                .poll(
                    async () => {
                        const runs = await readRuns();
                        return [runs.length, runs[0]?.kind ?? "record", runs[0]?.result];
                    },
                    { timeout: 15_000 },
                )
                .toEqual([count, kind, result]);
        }
        const recordNow = async (messageId: string) => {
            const reply = await runMemory(page, { type: "memoryRecord", messageId });
            expect(reply.terminal, JSON.stringify(reply)).toMatchObject({ type: "done" });
        };
        const contents = async () => {
            const response = await s.api<StructuredMemoryContentsAnswer>(memoryPath);
            expect(response.status).toBe(200);
            return response.body;
        };
        await recordNow("a1");
        await waitForRun(1, "record");
        const [recorded] = await readRuns();
        expect(recorded).toMatchObject({
            model: modelId,
            modelName,
            receipt: { patchDeferred: true },
            labels: { [harbor.id]: harbor.title, [ended.id]: ended.title, [landing.id]: landing.title },
            usage: {
                stages: expect.arrayContaining([expect.objectContaining({ stage: "patch", status: "deferred" })]),
            },
        });
        expect((await contents()).pendingPatchStatus).toEqual({ actionable: 2, held: 0 });

        await expect(chatMenu).toBeVisible();
        await chatMenu.click();
        await page.getByText("Structured Memory", { exact: true }).click();
        const panel = page.getByRole("dialog", { name: "Structured Memory" });
        const logTab = panel.getByRole("button", { name: "Log", exact: true });
        const timelineTab = panel.getByRole("button", { name: "Timeline", exact: true });

        // Flush in `src/lib/Others/StructuredMemory/StructuredMemoryPanel.svelte`, then check chapters
        // in `src/lib/Others/StructuredMemory/TimelineTab.svelte` and review proposals in
        // `src/lib/Others/StructuredMemory/ThreadsTab.svelte`.
        await test.step("Flush deferred page updates, make a chapter, and accept a thread proposal", async () => {
            const pendingLine = panel.locator('[data-memory-pending-patches="2"]');
            await pendingLine.getByRole("button", { name: "Apply now", exact: true }).click();
            await waitForRun(2, "flush");
            await expect(pendingLine).toHaveCount(0);
            expect((await contents()).pendingPatchStatus).toEqual({ actionable: 0, held: 0 });
            const [flushed] = await readRuns();
            expect(flushed.receipt?.warnings).not.toContainEqual(expect.objectContaining({ kind: "notASlot" }));
            const saved = await s.api<StructuredMemoryPackageRound>(`${memoryPath}/package`);
            expect(saved.status).toBe(200);
            for (const [id, slot, body] of [
                [quay.id, "currentState", "We reach the quay."],
                [harbor.id, heading, updatedBody],
            ]) {
                expect(saved.body.pages.find((entry) => entry.id === id)?.sections).toContainEqual(
                    expect.objectContaining({ heading: slot, body }),
                );
            }

            await timelineTab.click();
            await panel.locator("[data-memory-chapters-make]").click();
            await waitForRun(3, "chapter");
            const chapterRow = panel.locator("[data-memory-chapter]");
            await expect(chapterRow.locator("[data-memory-chapter-title]")).toHaveText(chapter.title);
            await expect(chapterRow.locator("[data-memory-chapter-stale]")).toHaveCount(0);

            const {
                body: {
                    chapters: [made],
                },
                status,
            } = await s.api<StructuredMemoryChaptersAnswer>(`${memoryPath}/chapters`);
            expect(status).toBe(200);
            expect(made.events.map(({ id }) => id)).toEqual(earlierEvents.slice(0, 4).map(({ id }) => id));
            const edited = await s.api(`${memoryPath}/edits`, {
                method: "POST",
                body: JSON.stringify({
                    revision: (await contents()).revision,
                    edit: {
                        kind: "eventText",
                        eventId: made.events[0].id,
                        title: "Revised survey leg",
                        summary: "The map was corrected.",
                    },
                }),
            });
            expect(edited.status, JSON.stringify(edited.body)).toBe(200);
            await panel.locator("[data-memory-panel-refresh]").click();
            await expect(chapterRow.locator("[data-memory-chapter-stale]")).toHaveText("Out of date");

            await panel.getByRole("button", { name: /^Threads/ }).click();
            await panel.locator("[data-memory-thread-review]").click();
            const proposal = panel.locator("[data-memory-thread-proposal]");
            await expect(proposal).toContainText(reviewReason);
            const edit = page.waitForResponse((response) => response.url().endsWith(`${memoryPath}/edits`));
            await proposal.locator('[data-memory-thread-proposal-action="accept"]').click();
            expect((await edit).status()).toBe(200);
            await expect(proposal).toHaveCount(0);
            expect((await contents()).threads).toContainEqual(
                expect.objectContaining({ id: openThread.id, state: "done" }),
            );
            await waitForRun(4, "threadReview");
        });

        await panel.locator("[data-memory-panel-close]").click();
        await recordNow("a2");
        await waitForRun(5, "record", "failed");
        expect(requests).toEqual(Array(5).fill("harbor-mock"));
        const runs = await readRuns();
        for (const [kind, subject] of [
            ["flush", { events: 2, pages: 2 }],
            ["chapter", { title: chapter.title, events: 4 }],
            ["threadReview", { threads: 1, verdicts: { done: 1, cancelled: 0, keep: 0 } }],
        ] as const) {
            expect(runs.find((run) => run.kind === kind)).toMatchObject({ kind, result: "recorded", subject });
        }

        // Exercise the model name saved on the run after the model leaves the catalogue.
        await page.evaluate(async (id) => {
            const { settings } = await import("/src/ts/storage/settingsViews.svelte.ts");
            settings.customModels = settings.customModels.filter((model) => model.id !== id);
        }, modelId);
        await settle(page);
        await chatMenu.click();
        await page.getByText("Structured Memory", { exact: true }).click();
        await panel.locator("[data-memory-panel-tools]").click();
        await logTab.click();

        const log = panel.locator("[data-memory-log]");
        const summary = log.locator("[data-memory-log-summary]");
        const cards = log.locator("[data-memory-run]");
        const record = log.locator('[data-memory-run-kind="record"][data-memory-run="recorded"]');
        const failure = log.locator('[data-memory-run="failed"]');
        const disclosure = (card: Locator) => card.getByRole("button", { expanded: false });

        // Filtering `src/lib/Others/StructuredMemory/LogTab.svelte` affects the cards. The summary
        // in `src/lib/Others/StructuredMemory/RunTokenBreakdown.svelte` counts the whole chat.
        await test.step("Show whole-chat usage and filter the run cards", async () => {
            const input = runs.reduce((sum, run) => sum + run.inputTokens, 0);
            const output = runs.reduce((sum, run) => sum + run.outputTokens, 0);
            const total = input + output;
            const inputShare = Math.round((input / total) * 100);
            await expect(summary.getByRole("heading", { name: /Token usage.*Whole chat/ })).toBeVisible();
            await expect(summary).not.toContainText(rawIdentifier);
            await expect(summary.getByText(`${total.toLocaleString("en-US")} tokens total`)).toBeVisible();
            await expect(
                summary.getByText(`Tokens: ${input} in (${inputShare}%), ${output} out (${100 - inputShare}%)`),
            ).toBeVisible();
            const ratio = summary.locator("[data-memory-token-ratio]");
            await expect(ratio).toBeVisible();
            expect(
                await ratio
                    .locator(":scope > span")
                    .evaluateAll((segments) =>
                        segments.map((segment) => parseFloat((segment as HTMLElement).style.width)),
                    ),
            ).toEqual([expect.closeTo((input / total) * 100, 2), expect.closeTo((output / total) * 100, 2)]);
            const chips = log.getByRole("group", { name: "Filter loaded runs" });
            for (const [name, expected] of [
                [
                    "All",
                    ["record/failed", "threadReview/recorded", "chapter/recorded", "flush/recorded", "record/recorded"],
                ],
                ["Recording", ["record/failed", "record/recorded"]],
                ["Apply changes", ["flush/recorded"]],
                ["Chapters and reviews", ["threadReview/recorded", "chapter/recorded"]],
                ["Failures and warnings", ["record/failed", "record/recorded"]],
            ] as const) {
                const chip = chips.getByRole("button", { name, exact: true });
                await chip.click();
                await expect(chip).toHaveAttribute("aria-pressed", "true");
                await expect(cards).toHaveCount(expected.length);
                expect(
                    await cards.evaluateAll((rows) =>
                        rows.map((row) => {
                            const { memoryRunKind, memoryRun } = (row as HTMLElement).dataset;
                            return `${memoryRunKind}/${memoryRun}`;
                        }),
                    ),
                ).toEqual(expected);
            }
            await chips.getByRole("button", { name: "All", exact: true }).click();
        });

        await test.step("Show each command's outcome, stage token counts, and input slots", async () => {
            for (const [kind, stage, slot, slotName, label, outcome] of [
                ["record", "analysis", "messages", "Target messages", "Recording", "Page updates deferred"],
                ["flush", "patch", "cast", "Target pages", "Apply changes", "2 pages updated"],
                ["chapter", "chapter", "events", "Event list", "Chapter", "4 events in chapter"],
                [
                    "threadReview",
                    "threadReview",
                    "threads",
                    "Open threads",
                    "Thread review",
                    "Done 1 · Cancel 0 · Keep 0",
                ],
            ] as const) {
                const card = log.locator(`[data-memory-run-kind="${kind}"][data-memory-run="recorded"]`);
                const header = disclosure(card);
                await expect(header).toContainText(`${label} · Recorded`);
                await expect(header).toContainText(modelName);
                await header.click();
                await expect(card).toContainText(outcome);
                const section = card.locator(`[data-memory-token-stage="${stage}"]`);
                const run = runs.find((run) => (run.kind ?? "record") === kind && run.result === "recorded");
                const usage = run?.usage?.stages.find((entry) => entry.stage === stage);
                if (!usage) throw new Error(`The ${kind} run has no ${stage} usage`);
                await expect(section.getByText("1 model call")).toBeVisible();
                await expect(section.locator('[data-memory-stage-status="ok"]')).toHaveText("Complete");
                await expect(
                    section.getByText(`Tokens: ${usage.inputTokens} in, ${usage.outputTokens} out`),
                ).toBeVisible();
                await expect(section.locator("[data-memory-slot-bar]")).toBeVisible();
                const count = usage.inputBreakdown?.[slot] ?? 0;
                expect(count).toBeGreaterThan(0);
                await expect(section.locator(`[data-memory-slot="${slot}"]`)).toHaveText(
                    `${slotName} · ${count.toLocaleString("en-US")} tokens`,
                );
            }
            await expect(record.locator('[data-memory-token-stage="patch"] [data-memory-stage-status]')).toHaveText(
                "Deferred",
            );
            const changes = log.locator('[data-memory-run-kind="flush"] section', {
                has: page.getByRole("heading", { name: "Applied changes", exact: true }),
            });
            await expect(changes.getByRole("button", { name: harbor.title, exact: true })).toBeVisible();
            await expect(changes.getByRole("button", { name: "Overview", exact: true })).toBeVisible();
        });

        // `src/lib/Others/StructuredMemory/MemoryEventFacts.svelte` links live records through
        // `src/lib/Others/StructuredMemory/MemoryLinkButton.svelte`.
        await test.step("Resolve names in event facts and keep the failed answer as plain text", async () => {
            for (const [heading, line, names] of [
                [null, "Participants:", [mira.title, harbor.title, landing.title]],
                ["State changes", "Closed at dusk", [harbor.title]],
                ["Knowledge", "Known by:", [mira.title]],
                ["Relationship shifts", "trust grew", [mira.title, ren.title]],
                ["Threads", "Closed:", [ended.title]],
                ["Page candidates", "Update existing page", [harbor.title]],
            ] as const) {
                if (heading) await expect(record.getByRole("heading", { name: heading, exact: true })).toBeVisible();
                const facts = record.locator("p").filter({ hasText: line });
                for (const name of names) await expect(facts.getByRole("button", { name, exact: true })).toBeVisible();
            }
            await expect(record.locator("p").filter({ hasText: /\(knows\)/ })).toContainText(updatedBody);
            await expect(log).not.toContainText(rawIdentifier);

            await disclosure(failure).click();
            const answer = failure.locator("[data-memory-run-answer]");
            await expect(answer).toBeVisible();
            await expect(answer).toHaveText(rawAnswer);
            await expect(answer.locator("[data-raw-model-markup]")).toHaveCount(0);
        });

        await test.step("Keep expanded cards within the mobile viewport", async () => {
            const desktop = page.viewportSize()!;
            await page.setViewportSize({ width: 375, height: 812 });
            await expect(failure.locator("[data-memory-run-answer]")).toBeVisible();
            expect(await page.evaluate(() => window.innerWidth)).toBe(375);
            await expect
                .poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth))
                .toBeLessThanOrEqual(0);
            async function expectWrappingRow(row: Locator, wrapsToSecondLine = false) {
                await expect(row).toBeVisible();
                const layout = await row.evaluate((element) => {
                    const blocks = [element, ...Array.from(element.children)];
                    const bounds = blocks.map((block) => block.getBoundingClientRect());
                    return {
                        wrap: getComputedStyle(element).flexWrap,
                        children: element.children.length,
                        inside: bounds.every(({ left, right }) => left >= 0 && right <= window.innerWidth),
                        fits: blocks.every((block) => block.scrollWidth <= block.clientWidth),
                        rows: new Set(bounds.slice(1).map(({ y }) => Math.round(y))).size,
                    };
                });
                expect(layout).toMatchObject({ wrap: "wrap", inside: true, fits: true });
                expect(layout.children).toBeGreaterThan(1);
                if (wrapsToSecondLine) expect(layout.rows).toBeGreaterThan(1);
            }
            const ratio = summary.locator("[data-memory-token-ratio]");
            await expectWrappingRow(ratio.locator(".."));
            const box = (await ratio.boundingBox())!;
            expect(box.x).toBeGreaterThanOrEqual(0);
            expect(box.x + box.width).toBeLessThanOrEqual(375);
            await expectWrappingRow(log.getByRole("group", { name: "Filter loaded runs" }), true);
            await expectWrappingRow(record.getByText("Page update · Deferred", { exact: true }).locator(".."));
            await expectWrappingRow(
                record.locator('[data-memory-token-stage="analysis"] [data-memory-slot="messages"]').locator(".."),
                true,
            );
            await page.setViewportSize(desktop);
        });

        // Check both the selected row in `src/lib/Others/StructuredMemory/PagesTab.svelte` and the
        // detail pane rendered by `src/lib/Others/StructuredMemory/MemoryTwoPane.svelte`.
        await test.step("Open the linked page and focus the ended thread", async () => {
            const participants = record.locator("p").filter({ hasText: "Participants:" });
            await participants.getByRole("button", { name: harbor.title, exact: true }).click();
            await expect(panel).toHaveAttribute("data-memory-panel", "pages");
            await expect(panel.locator(`[data-memory-page="${harbor.id}"]`)).toHaveAttribute("aria-current", "true");
            await expect(panel.locator("[data-memory-page-detail]")).toContainText(updatedBody);

            await panel.locator("[data-memory-panel-tools]").click();
            await logTab.click();
            await disclosure(record).click();
            await record
                .locator("p")
                .filter({ hasText: "Closed:" })
                .getByRole("button", { name: ended.title, exact: true })
                .click();
            await expect(panel).toHaveAttribute("data-memory-panel", "threads");
            await expect(panel.locator("[data-memory-thread-filter]")).toHaveAttribute(
                "data-memory-thread-filter",
                "ended",
            );
            await expect(panel.getByRole("button", { name: new RegExp(ended.title) })).toHaveAttribute(
                "aria-expanded",
                "true",
            );
            await expect(panel.getByRole("button", { name: new RegExp(otherEnded.title) })).toHaveAttribute(
                "aria-expanded",
                "false",
            );
            await expect(panel.locator(`[data-memory-thread-state="${ended.id}"]`)).toHaveValue("done");
            await expect(panel.getByRole("button", { name: new RegExp(openThread.title) })).toHaveAttribute(
                "aria-expanded",
                "false",
            );
        });

        await test.step("Retain a trashed or purged page's name, and localize the fallback for an older run", async () => {
            const participants = record.locator("p").filter({ hasText: "Participants:" });
            await panel.locator("[data-memory-panel-tools]").click();
            await logTab.click();
            await disclosure(record).click();
            await participants.getByRole("button", { name: landing.title, exact: true }).click();
            await panel.getByRole("button", { name: "Manage", exact: true }).click();
            await panel.locator("[data-memory-trash]").click();
            const trashed = panel.locator(`[data-memory-trash-page="${landing.id}"]`);
            await expect(trashed).toBeVisible();

            await panel.locator("[data-memory-panel-tools]").click();
            await logTab.click();
            await disclosure(record).click();
            await expect(participants.getByText(landing.title, { exact: true })).toBeVisible();
            await expect(participants.getByRole("button", { name: landing.title, exact: true })).toHaveCount(0);

            await panel.locator("[data-memory-panel-tools]").click();
            await panel.getByRole("button", { name: "Pages", exact: true }).click();
            await trashed.click();
            await panel.locator("[data-memory-purge]").click();
            await page.getByRole("button", { name: "YES", exact: true }).click();
            await expect(trashed).toHaveCount(0);
            const saved = await contents();
            expect([...saved.pages, ...saved.trash]).not.toContainEqual(expect.objectContaining({ id: landing.id }));

            await panel.locator("[data-memory-panel-tools]").click();
            await logTab.click();
            await disclosure(record).click();
            await expect(participants.getByText(landing.title, { exact: true })).toBeVisible();
            await expect(participants.getByRole("button", { name: landing.title, exact: true })).toHaveCount(0);

            await page.evaluate(async () => {
                const { settings } = await import("/src/ts/storage/settingsViews.svelte.ts");
                settings.ui.language = "ko";
            });
            await settle(page);
            await page.reload();
            await chatMenu.click();
            await page
                .locator("span")
                .and(page.getByText("구조화 메모리", { exact: true }))
                .click();
            const localized = page.getByRole("dialog", { name: "구조화 메모리" });
            const localizedLog = localized.getByRole("button", { name: "로그", exact: true });

            // The restore route accepts pages, events and threads; omit this one saved label in the
            // real detail response to reproduce the shape returned for a legacy run.
            const detail = `**${memoryPath}/runs/${recorded.id}?*`;
            await page.route(detail, async (route) => {
                const response = await route.fetch();
                const legacy: StructuredMemoryRunDetail = await response.json();
                delete legacy.run.labels?.[landing.id];
                await route.fulfill({ response, json: legacy });
            });
            try {
                await localized.locator("[data-memory-panel-tools]").click();
                await localizedLog.click();
                const localizedRecord = localized.locator(
                    '[data-memory-run-kind="record"][data-memory-run="recorded"]',
                );
                await disclosure(localizedRecord).click();
                for (const name of ["상태 변화", "획득한 정보", "관계 변화", "스레드", "문서 반영 후보"]) {
                    await expect(localizedRecord.getByRole("heading", { name, exact: true })).toBeVisible();
                }
                const names = localizedRecord.locator("p").filter({ hasText: "등장인물:" });
                await expect(names.getByRole("button", { name: mira.title, exact: true })).toBeVisible();
                await expect(names.getByText("삭제된 문서", { exact: true })).toHaveAttribute("title", landing.id);
                await expect(names).not.toContainText(landing.id);
            } finally {
                await page.unroute(detail);
            }
        });
        expect(s.errors).toEqual([]);
    } finally {
        try {
            if (!page.isClosed()) await page.close();
            if (originals.size) {
                const [character, ...restores] = await Promise.all([
                    serverRecord(s, "characters", ref.chaId),
                    ...Array.from(originals, async ([kind, data]) => {
                        const current = await serverRecord(s, kind);
                        return { kind, id: "main", baseRevision: current.revision, data };
                    }),
                ]);
                await batch(s, {
                    ops: [
                        ...restores,
                        { kind: "characters", id: ref.chaId, baseRevision: character.revision, delete: true },
                    ],
                });
            }
        } finally {
            await new Promise<void>((resolve) => provider.close(() => resolve()));
        }
    }
});
