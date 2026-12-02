import { createHash, randomUUID } from "node:crypto";
import http from "node:http";
import type { CustomModel, Message } from "../shared/database.ts";
import { createHypaV3Preset } from "../shared/hypaV3Presets.ts";
import type { GenerationCommand } from "../shared/jobs.ts";
import { LLMFlags, LLMFormat, LLMTokenizer } from "../shared/llm.ts";
import type { HypaV3Preset } from "../shared/memory.ts";
import { normalizeModelPreset, normalizeModelProfile } from "../shared/presets.ts";
import type { MemoryEvent, MemoryPage, MemoryThread, StructuredMemoryRunsRound } from "../shared/structuredMemory.ts";
import { memorySourceHashFields, memorySourceHashOf } from "../shared/structuredMemory.ts";
import { openCharacterChat } from "../util/playwright/stack.mjs";
import { expect, settle, test, type Page } from "./fixtures";
import { serverRecord, session, type BatchBody, type Session } from "./multiClient";

test.use({ locale: "en-US" });

const ref = { chaId: randomUUID(), chatId: randomUUID() };
const memoryPath = `/api/memory/structured/${ref.chaId}/${ref.chatId}`;
const modelName = "Harbor recorder";
const rawIdentifier = /\b[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\b|xcustom:::/i;
const rawAnswer = "<strong data-raw-model-markup>Unparsed response</strong> " + "harbor".repeat(100);
const heading = "Gate schedule";
const updatedBody = "The harbor gate closes at dusk.";
const eventTitle = "The dusk crossing";

function location(title: string): MemoryPage {
    return {
        id: randomUUID(),
        type: "location",
        title,
        aliases: [],
        sections: [],
        contextMode: "auto",
        links: [],
        retrieval: { keywords: [] },
        history: [],
    };
}

const harbor = location("North Harbor");
const quay = location("South Quay");
const trash = { ...location("Old Landing"), trashedAt: Date.UTC(2026, 0, 1) };
const ended = {
    id: randomUUID(),
    title: "Recover the harbor key",
    state: "done",
    who: [harbor.id],
} satisfies MemoryThread;
const otherEnded = { id: randomUUID(), title: "Find the lantern", state: "cancelled", who: [] } satisfies MemoryThread;
const openThread = { id: randomUUID(), title: "Find the ferry", state: "open", who: [] } satisfies MemoryThread;

const messages: Message[] = [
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
    participants: [harbor.id, trash.id],
    storyTime: { text: "" },
    keyLines: [],
    stateChanges: [],
    knowledge: [],
    relationshipShifts: [],
    openThreads: { add: [], close: [ended.id], transitions: [] },
};

const pending = {
    ...analysis,
    id: randomUUID(),
    title: "Arrival at the quay",
    summary: "We reach the quay.",
    participants: [quay.id],
    openThreads: { add: [], close: [], transitions: [] },
    writerRun: randomUUID(),
    status: "active",
    sources: messages.slice(0, 2).map((message, index) => ({
        messageId: message.chatId!,
        index,
        hash: memorySourceHashOf(createHash("sha256").update(memorySourceHashFields(message, 3)).digest("hex"), 3),
    })),
    pendingPatch: { targets: [{ pageId: quay.id, reason: "The party reached the quay." }] },
} satisfies Omit<MemoryEvent, "createdRevision">;

const patch = (pageId: string, section: string, body: string) => ({
    patches: [{ pageId, heading: section, op: "upsert", body }],
});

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
        // The Log must show analysis and applied page changes on the same recording.
        structured: { laneSplit: "manual", laneTargets: { pages: 0, events: 0 }, patchBatchEvents: 1 },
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
            pages: [harbor, quay, trash],
            threads: [ended, otherEnded, openThread],
            events: [pending],
        }),
    });
    expect(restored.status, JSON.stringify(restored.body)).toBe(200);
    expect(restored.body.restored).toBe(true);
    return model.id;
}

type LogCommand = Extract<GenerationCommand, { type: "memoryFlush" | "memoryRecord" | "memoryThreadReview" }>;

async function runMemory(page: Page, command: LogCommand) {
    return page.evaluate(
        async ({ ref, command }) => {
            const { selectedCharacter } = await import("/src/ts/storage/characterStore.svelte.ts");
            const { runServerJob } = await import("/src/ts/process/serverCommands.ts");
            const owner = selectedCharacter();
            if (owner?.chaId !== ref.chaId) throw new Error("The seeded character did not load");
            const reports: NonNullable<Parameters<typeof runServerJob>[3]["reports"]> = [];
            const result = await runServerJob(
                owner,
                ref,
                {
                    kind: "command",
                    command,
                    label: command.type,
                    context: { mode: "manual" },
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
        JSON.stringify(patch(quay.id, "Arrival", "We reach the quay.")),
        JSON.stringify({ ...analysis, pageCandidates: [{ targetId: harbor.id, reason: "Gate hours", confidence: 1 }] }),
        JSON.stringify(patch(harbor.id, heading, updatedBody)),
        JSON.stringify({
            reviews: [{ threadId: openThread.id, verdict: "keep", reason: "The ferry is still missing." }],
        }),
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
    await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
    try {
        await s.open();
        // Unload the app before seeding and keep the session's init scripts on localhost.
        await page.goto("/manifest.json");
        const url = `http://127.0.0.1:${(provider.address() as { port: number }).port}/v1/chat/completions`;
        const modelId = await seed(s, url, originals);
        await s.open();
        await openCharacterChat(page, ref.chaId);
        await expect(page.locator('.risu-chat[data-chat-id="a2"]')).toBeVisible();

        const logData = await test.step("Record runs through the local mock provider", async () => {
            const commands: [LogCommand, "recorded" | "failed"][] = [
                [{ type: "memoryFlush" }, "recorded"],
                [{ type: "memoryRecord", messageId: "a1" }, "recorded"],
                [{ type: "memoryThreadReview", threadIds: [openThread.id] }, "recorded"],
                [{ type: "memoryRecord", messageId: "a2" }, "failed"],
            ];
            const readRuns = async () => {
                const answer = await s.api<StructuredMemoryRunsRound>(`${memoryPath}/runs`);
                expect(answer.status, JSON.stringify(answer.body)).toBe(200);
                return answer.body.runs;
            };
            for (const [index, [command, result]] of commands.entries()) {
                const reply = await runMemory(page, command);
                expect(reply.terminal, JSON.stringify(reply)).toMatchObject({ type: "done" });
                // Manual recording can queue work after the command returns.
                await expect
                    .poll(
                        async () => {
                            const runs = await readRuns();
                            return [runs.length, runs[0]?.result];
                        },
                        { message: `${command.type} should save a ${result} run`, timeout: 15_000 },
                    )
                    .toEqual([index + 1, result]);
            }
            expect(requests).toEqual(Array(5).fill("harbor-mock"));
            const runs = await readRuns();
            const recorded = runs.find((run) => (run.kind ?? "record") === "record" && run.result === "recorded");
            expect(recorded).toMatchObject({
                model: modelId,
                modelName,
                labels: { [harbor.id]: harbor.title, [ended.id]: ended.title, [trash.id]: trash.title },
                receipt: { pages: expect.arrayContaining([expect.objectContaining({ pageId: harbor.id })]) },
            });
            if (!recorded?.usage) throw new Error("The recording has no stage usage");

            // Remove the model from the catalogue to exercise the name saved on the run.
            await page.evaluate(async (id) => {
                const { settings } = await import("/src/ts/storage/settingsViews.svelte.ts");
                settings.customModels = settings.customModels.filter((model) => model.id !== id);
            }, modelId);
            await settle(page);
            return { runs, usage: recorded.usage };
        });

        const chatMenu = page.locator("textarea.text-input-area ~ button:has(svg.lucide-menu)");
        await expect(chatMenu).toBeVisible();
        await chatMenu.click();
        await page.getByText("Structured Memory", { exact: true }).click();
        const panel = page.getByRole("dialog", { name: "Structured Memory" });
        const logTab = panel.getByRole("button", { name: "Log", exact: true });
        await logTab.click();

        const log = panel.locator("[data-memory-log]");
        const summary = log.locator("[data-memory-log-summary]");
        const cards = log.locator("[data-memory-run]");
        const record = log.locator('[data-memory-run-kind="record"][data-memory-run="recorded"]');
        const failure = log.locator('[data-memory-run="failed"]');
        const disclosure = (card: typeof record) => card.getByRole("button", { expanded: false });

        await test.step("Show whole-chat usage and filter the run cards", async () => {
            const input = logData.runs.reduce((sum, run) => sum + run.inputTokens, 0);
            const output = logData.runs.reduce((sum, run) => sum + run.outputTokens, 0);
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
                ["All", ["record/failed", "threadReview/recorded", "record/recorded", "flush/recorded"]],
                ["Recording", ["record/failed", "record/recorded"]],
                ["Apply changes", ["flush/recorded"]],
                ["Chapters and reviews", ["threadReview/recorded"]],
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
        });

        await test.step("Show run details and keep the model response as plain text", async () => {
            await expect(disclosure(record)).toContainText(modelName);
            await disclosure(record).click();
            for (const [stage, slot, name] of [
                ["analysis", "messages", "Target messages"],
                ["patch", "cast", "Target pages"],
            ] as const) {
                const section = record.locator(`[data-memory-token-stage="${stage}"]`);
                const usage = logData.usage.stages.find((entry) => entry.stage === stage);
                if (!usage) throw new Error(`The run has no ${stage} usage`);
                await expect(section.getByText("1 model call")).toBeVisible();
                await expect(
                    section.getByText(`Tokens: ${usage.inputTokens} in, ${usage.outputTokens} out`),
                ).toBeVisible();
                await expect(section.locator("[data-memory-slot-bar]")).toBeVisible();
                const count = usage.inputBreakdown?.[slot] ?? 0;
                expect(count).toBeGreaterThan(0);
                await expect(section.locator(`[data-memory-slot="${slot}"]`)).toHaveText(
                    `${name} · ${count.toLocaleString("en-US")} tokens`,
                );
            }
            const changes = record.locator("section", {
                has: page.getByRole("heading", { name: "Applied changes", exact: true }),
            });
            await expect(changes.getByRole("button", { name: harbor.title, exact: true })).toBeVisible();
            await expect(changes.getByRole("button", { name: heading, exact: true })).toBeVisible();
            await expect(
                record.locator("p").filter({ hasText: "Participants:" }).getByText(trash.title, { exact: true }),
            ).toBeVisible();
            await expect(record.getByRole("button", { name: trash.title, exact: true })).toHaveCount(0);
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
            await page.setViewportSize(desktop);
        });

        await test.step("Open the linked page and focus the ended thread", async () => {
            const participants = record.locator("p").filter({ hasText: "Participants:" });
            await participants.getByRole("button", { name: harbor.title, exact: true }).click();
            await expect(panel).toHaveAttribute("data-memory-panel", "pages");
            await expect(panel.locator(`[data-memory-page="${harbor.id}"]`)).toHaveAttribute("aria-current", "true");
            await expect(panel.locator("[data-memory-page-detail]")).toContainText(updatedBody);

            await logTab.click();
            await disclosure(record).click();
            await record
                .locator("p")
                .filter({ hasText: "Referenced an ended thread" })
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
            await expect(panel.getByRole("button", { name: new RegExp(openThread.title) })).toHaveCount(0);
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
