import { startProvider } from "./tests/provider";
import { cleanupFixture } from "./tests/fixtureCleanup";
import { pageSession, type PageSession } from "./tests/pageSession";
import { randomUUID } from "node:crypto";
import { expect, settle, test, type Page } from "./fixtures";
import type { loreBook } from "../shared/database.ts";
import type { ContextDynamicSection, ContextReport } from "../shared/contextReport.ts";
import {
    DEFAULT_DYNAMIC_COMPACTION_POLICY,
    DYNAMIC_COMPACTION_PATH,
    dynamicUsageTokens,
    type DynamicCompactionPreview,
} from "../shared/dynamicCompaction.ts";
import { PROMPT_SNAPSHOTS_CHAT_PATH } from "../shared/promptSnapshots.ts";
import { chatBindingFixture, modelFixtureOps } from "../util/playwright/modelProfiles.mjs";
import { isolateContext, openCharacterChat } from "../util/playwright/stack.mjs";

// A person's dynamic section compaction end to end: the main connection's compaction limit set in the
// Connections page, a lore-only chat whose `dynamic` card holds a snapshot and its updates, the context
// meter's figures and compaction panel, a schedule and its cancellation, "Compact now", the next send's
// single new snapshot at the provider, and the prompt inspector's rows for that request.
// Covers src/lib/Setting/Pages/ModelProfilesSettings.svelte, src/lib/Setting/Pages/Model/ModelProfileEditor.svelte,
// src/lib/Setting/Pages/DynamicCompactionSettings.svelte, src/lib/ChatScreens/ContextMeter.svelte,
// src/lib/ChatScreens/DynamicCompactionPanel.svelte, src/ts/process/dynamicCompaction.ts,
// src/lib/Others/DynamicSectionDetails.svelte, src/lib/Others/dynamicSectionRows.ts,
// src/lib/Others/PromptCacheInspectorModal.svelte, server/src/routes/dynamicSection.ts,
// server/src/prompt/dynamicSection.ts, server/src/prompt/loreDynamicItems.ts.
// The real server/Vite/browser stack sends only to a loopback OpenAI-compatible provider. The spec owns one
// character and one extra prompt preset, and puts the shared records it changes back at the end.

const lore = (comment: string, extra: Partial<loreBook>): loreBook => ({
    id: randomUUID(),
    comment,
    key: "",
    secondkey: "",
    content: "",
    mode: "normal",
    alwaysActive: false,
    selective: false,
    useRegex: false,
    insertorder: 100,
    bookVersion: 2,
    ...extra,
});

const blank = (chaId: string, name: string, globalLore: loreBook[]) => ({
    chaId,
    name,
    type: "character",
    firstMessage: "",
    desc: "",
    notes: "",
    chatFolders: [],
    emotionImages: [],
    bias: [],
    viewScreen: "none",
    globalLore,
    utilityBot: false,
    customscript: [],
    exampleMessage: "",
    creatorNotes: "",
    systemPrompt: "",
    postHistoryInstructions: "",
    alternateGreetings: [],
    tags: [],
    creator: "",
    characterVersion: "",
    personality: "",
    scenario: "",
    firstMsgIndex: -1,
    replaceGlobalNote: "",
    triggerscript: [],
});

/** A label from `src/lang`, called with `args` when it is a function (functions do not cross `evaluate`). */
const say = (page: Page, path: string, ...args: unknown[]) =>
    page.evaluate(
        async ({ path, args }) => {
            const { language } = await import("/src/lang/index.ts");
            let value: any = language;
            for (const key of path.split(".")) value = value[key];
            return (typeof value === "function" ? value(...args) : value) as string;
        },
        { path, args },
    );

/** A number as the page formats it (`toLocaleString`, as the meter and the panel do). */
const fmt = (page: Page, value: number) => page.evaluate((value) => value.toLocaleString(), value);
const tokens = async (page: Page, value: number) => say(page, "contextUsage.tokens", await fmt(page, value));

const SHARED_KINDS = ["ui", "modelPresets", "modelProfiles", "providers", "presets", "characterOrder"] as const;

test("a person's compaction of the dynamic section is previewed, scheduled, cancelled, applied, sent and inspected", async ({
    page,
    baseURL,
}) => {
    test.setTimeout(300_000);
    // Each provider request's body, in order. Replies are numbered so each turn's row can be told apart.
    const bodies: string[] = [];
    const provider = await startProvider(async (req, res) => {
        const parts: Buffer[] = [];
        for await (const chunk of req) parts.push(chunk as Buffer);
        const body = JSON.parse(Buffer.concat(parts).toString() || "{}");
        bodies.push(JSON.stringify(body));
        const text = `Mock reply ${bodies.length}.`;
        // Usage lets the meter show its cost chip, the inspector's entry point.
        const usage = {
            prompt_tokens: 1_000,
            completion_tokens: 10,
            total_tokens: 1_010,
            prompt_tokens_details: { cached_tokens: 0 },
        };
        if (body.stream === true) {
            res.writeHead(200, { "content-type": "text/event-stream" });
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`);
            res.write(`data: ${JSON.stringify({ choices: [], usage })}\n\n`);
            res.end("data: [DONE]\n\n");
            return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: text } }], usage }));
    });
    const providerUrl = `${provider.origin}/v1/chat/completions`;
    const blocked = await isolateContext(page.context());
    const s = pageSession(page, baseURL!);

    const chaId = randomUUID();
    const chatId = randomUUID();
    const presetId = randomUUID();
    const saved: Record<string, { revision: unknown; data: any }> = {};
    let seeded = false;

    try {
        await s.open();
        await settle(page);
        await page.goto("about:blank");
        for (const kind of SHARED_KINDS) {
            const read = await s.api(`/api/resources/${kind}/main`);
            expect(read.status, `${kind}: ${JSON.stringify(read.body)}`).toBe(200);
            saved[kind] = read.body;
        }
        const personas = (await s.api("/api/resources/personas/main")).body;

        // The always-active entry stays in the `lorebook` card; the keyword entries go to the `dynamic` card's
        // section (`splitLore`, `loreDynamicItems.ts`), one more each turn.
        const always = lore("Always", { alwaysActive: true, content: "ALWAYS-LORE the city stands on a hill." });
        const dragon = lore("Dragon", { key: "dragon", content: "DRAGON-LORE the dragon sleeps under the hill." });
        const griffin = lore("Griffin", { key: "griffin", content: "GRIFFIN-LORE the griffin guards the gate." });
        const kraken = lore("Kraken", { key: "kraken", content: "KRAKEN-LORE the kraken lives in the bay." });
        const basePreset = saved.presets.data[0];
        const preset = {
            ...basePreset,
            id: presetId,
            name: "Dynamic compaction e2e",
            promptTemplate: [
                { type: "memory" },
                { type: "lorebook" },
                { type: "dynamic" },
                { type: "chat", rangeStart: 0, rangeEnd: "end" },
            ],
            promptSettings: { ...basePreset.promptSettings, loreCacheMode: "split" },
        };
        // `assumedCacheMinutes` above 0 lets a compaction be scheduled for the cache's assumed end.
        const modelOps = modelFixtureOps(
            {
                aiModel: "reverse_proxy",
                forceReplaceUrl: providerUrl,
                customProxyRequestModel: "mock",
                assumedCacheMinutes: 60,
            },
            saved.modelPresets,
            saved.modelProfiles,
        );
        const mainProfileId: string = (modelOps[1].data as any[])[0].mainSlot.profileId;
        const batch = await s.api("/api/resources/batch", {
            method: "POST",
            body: JSON.stringify({
                ops: [
                    {
                        kind: "ui",
                        id: "main",
                        baseRevision: saved.ui.revision,
                        data: {
                            ...saved.ui.data,
                            didFirstSetup: true,
                            useLegacyGUI: true,
                            useAutoSuggestions: false,
                            contextMeter: true,
                        },
                    },
                    ...modelOps,
                    {
                        kind: "providers",
                        id: "main",
                        baseRevision: saved.providers.revision,
                        data: { ...saved.providers.data, useStreaming: false, customTokenizer: "tik" },
                    },
                    {
                        kind: "presets",
                        id: "main",
                        baseRevision: saved.presets.revision,
                        data: [...saved.presets.data, preset],
                    },
                    {
                        kind: "characters",
                        id: chaId,
                        baseRevision: null,
                        data: blank(chaId, "Compaction speaker", [always, dragon, griffin, kraken]),
                    },
                    {
                        kind: "characterOrder",
                        id: "main",
                        baseRevision: saved.characterOrder.revision,
                        data: [...saved.characterOrder.data, chaId],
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
                                    name: "Compaction conversation",
                                    fmIndex: -1,
                                    ...chatBindingFixture(saved.modelPresets, saved.presets, personas),
                                    promptPresetId: presetId,
                                    message: [],
                                },
                            },
                        ],
                    },
                ],
            }),
        });
        seeded = batch.status === 200;
        expect(batch.status, JSON.stringify(batch.body)).toBe(200);
        await s.open();
        await settle(page);

        // 1. Settings: the main connection sets its own update limit.
        await page.evaluate(async (menu) => {
            const stores = await import("/src/ts/stores.svelte.ts");
            stores.settingsOpen.set(true);
            stores.SettingsMenuIndex.set(menu);
        }, 18 /* MODEL_PROFILES_SETTINGS_MENU in src/ts/settingsMenu.ts */);
        // Select the connection in the list of `src/lib/Setting/Pages/ModelProfilesSettings.svelte`.
        await page.locator(`[data-profile-id="${mainProfileId}"]`).click();
        // The accordion in `src/lib/Setting/Pages/Model/ModelProfileEditor.svelte` holds
        // `src/lib/Setting/Pages/DynamicCompactionSettings.svelte`.
        await page.getByRole("button", { name: await say(page, "dynamicCompaction.title"), exact: true }).click();
        const patchCount = page.locator("#connection-dynamic-compaction-patchCount");
        await expect(patchCount).toHaveValue("inherit");
        await patchCount.selectOption("limit");
        const patchCountValue = page.locator("#connection-dynamic-compaction-patchCount-value");
        await expect(patchCountValue).toHaveValue(String(DEFAULT_DYNAMIC_COMPACTION_POLICY.patchCount));
        await patchCountValue.fill("15");
        await patchCountValue.blur();
        await settle(page);
        const profiles = await s.api("/api/resources/modelProfiles/main");
        expect(profiles.body.data.find((p: { id: string }) => p.id === mainProfileId).dynamicCompaction).toEqual({
            patchCount: 15,
        });
        const policy = { ...DEFAULT_DYNAMIC_COMPACTION_POLICY, patchCount: 15 };
        await page.evaluate(async () => {
            const stores = await import("/src/ts/stores.svelte.ts");
            stores.settingsOpen.set(false);
        });

        await openCharacterChat(page, chaId);
        await expect(page.locator(".default-chat-screen")).toBeVisible();
        await expect(page).toHaveURL(new RegExp(`/chat/${chaId}/${chatId}`));

        const readChat = async () => {
            const result = await s.api("/api/resources/read", {
                method: "POST",
                body: JSON.stringify({ chats: [{ characterId: chaId, id: chatId }] }),
            });
            expect(result.status, JSON.stringify(result.body)).toBe(200);
            return result.body.chats[0].data as { message: { role: string; generationInfo?: { context?: unknown } }[] };
        };
        /** The newest reply's stored context report. */
        const lastReport = async () => {
            const message = (await readChat()).message.at(-1)!;
            expect(message.role).toBe("char");
            return message.generationInfo!.context as ContextReport;
        };
        const readPreview = async () => {
            const result = await s.api(`${DYNAMIC_COMPACTION_PATH}/${chaId}/${chatId}`);
            expect(result.status, JSON.stringify(result.body)).toBe(200);
            return result.body as DynamicCompactionPreview;
        };
        const meterChip = page.locator("button.context-meter-chip");
        const meter = page.locator(".context-meter-panel");
        const closeMeter = async () => {
            if (await meter.isVisible()) await meterChip.click();
            await expect(meter).toHaveCount(0);
        };
        /** Sends `text` through the composer of `src/lib/ChatScreens/DefaultChatScreen.svelte`; returns the provider body. */
        const send = async (text: string) => {
            await closeMeter();
            const replies = bodies.length + 1;
            const composer = page.locator("textarea.input-text").first();
            await composer.fill(text);
            await page.locator("button.button-icon-send").click();
            await expect(page.locator(".risu-chat").filter({ hasText: `Mock reply ${replies}.` })).toHaveCount(1, {
                timeout: 30_000,
            });
            await expect(page.locator('button[aria-labelledby="cancel"]')).toHaveCount(0);
            await settle(page);
            expect(bodies).toHaveLength(replies);
            const body = bodies.at(-1)!;
            expect(body).toContain(text);
            return body;
        };

        // 2. Three turns, each activating one more keyword entry: a snapshot, then an update per send.
        const first = await send("Tell me about the dragon.");
        expect(first).toContain("ALWAYS-LORE");
        expect(first).toContain("DRAGON-LORE");
        expect(first).not.toContain("<Update ");
        const firstSection = (await lastReport()).dynamicSection!;
        expect(firstSection).toMatchObject({ action: "compose", reason: "initial", patches: 0, policy });
        expect(firstSection.cacheTtlMs).toBe(60 * 60 * 1000);

        const second = await send("And the griffin at the gate?");
        expect(second).toContain("<Update 1>");
        expect(second).toContain("GRIFFIN-LORE");
        expect((await lastReport()).dynamicSection).toMatchObject({ action: "append", patches: 1, policy });

        const third = await send("What of the kraken in the bay?");
        expect(third).toContain("<Update 1>");
        expect(third).toContain("<Update 2>");
        expect(third).toContain("KRAKEN-LORE");
        const thirdReport = await lastReport();
        const thirdSection: ContextDynamicSection = thirdReport.dynamicSection!;
        expect(thirdSection).toMatchObject({ action: "append", patches: 2, policy });
        expect(thirdSection.patchTokens).toBeGreaterThan(0);

        // 3. The context meter (`src/lib/ChatScreens/ContextMeter.svelte`) shows the section's usage.
        await meterChip.click();
        const dynamicBlock = meter.locator("[data-context-meter-dynamic]");
        await expect(dynamicBlock).toBeVisible();
        await expect(dynamicBlock.locator("[data-context-meter-dynamic-total]")).toHaveText(
            await tokens(page, thirdReport.lore.cache!.tail),
        );
        // Rows of `src/lib/Others/DynamicSectionDetails.svelte` (`src/lib/Others/dynamicSectionRows.ts`).
        const meterRow = (key: string) =>
            dynamicBlock.locator(`[data-context-meter-dynamic-section] [data-dynamic-row="${key}"]`);
        await expect(meterRow("action")).toHaveText(await say(page, "dynamicSectionReport.appended", 2));
        await expect(meterRow("patchCount")).toHaveText(
            await say(page, "dynamicSectionReport.ofLimit", await fmt(page, 2), await fmt(page, 15)),
        );
        await expect(meterRow("patchTokens")).toHaveText(
            await say(
                page,
                "dynamicSectionReport.ofLimit",
                await tokens(page, thirdSection.patchTokens),
                await fmt(page, policy.patchTokens!),
            ),
        );
        await expect(meterRow("base")).toHaveText(
            await say(
                page,
                "dynamicSectionReport.baseValue",
                await fmt(page, thirdSection.baseTokens),
                await fmt(page, thirdSection.baseTokens + thirdSection.patchTokens),
            ),
        );

        // The preview of `src/lib/ChatScreens/DynamicCompactionPanel.svelte`, against the server's own.
        const panel = dynamicBlock.locator("[data-dynamic-compaction]");
        await panel.locator("[data-dynamic-compaction-open]").click();
        const previewBox = panel.locator("[data-dynamic-compaction-preview]");
        await expect(previewBox.locator("[data-dynamic-compaction-row=patches]")).toBeVisible();
        const before = await readPreview();
        if (!before.held || !before.estimate) throw new Error(`No held section: ${JSON.stringify(before)}`);
        const { estimate } = before;
        expect(before).toMatchObject({ busy: false, scheduled: false });
        expect(before.manual).toBeUndefined();
        expect(estimate.sent).toMatchObject({ patches: 2, baseTokens: thirdSection.baseTokens });
        expect(dynamicUsageTokens(estimate.sent)).toBe(thirdSection.baseTokens + thirdSection.patchTokens);
        expect(estimate.compacted.patches).toBe(0);
        expect(estimate.cacheTtlMs).toBe(60 * 60 * 1000);
        const freed = dynamicUsageTokens(estimate.sent) - dynamicUsageTokens(estimate.compacted);
        expect(freed).toBeGreaterThan(0);
        const previewRow = (key: string) => previewBox.locator(`[data-dynamic-compaction-row="${key}"]`);
        await expect(previewRow("current")).toHaveText(await tokens(page, dynamicUsageTokens(estimate.sent)));
        await expect(previewRow("patches")).toHaveText(await fmt(page, 2));
        await expect(previewRow("after")).toHaveText(
            await say(
                page,
                "dynamicSectionCompaction.estimate",
                await tokens(page, dynamicUsageTokens(estimate.compacted)),
            ),
        );
        await expect(previewRow("freed")).toHaveText(
            await say(page, "dynamicSectionCompaction.estimate", await tokens(page, freed)),
        );
        // Reading the preview changed nothing.
        expect(await readPreview()).toEqual(before);

        // 4a. A schedule for the cache's assumed end, then its cancellation.
        const now = previewBox.locator("[data-dynamic-compaction-now]");
        const schedule = previewBox.locator("[data-dynamic-compaction-schedule]");
        await expect(now).toBeEnabled();
        await expect(schedule).toBeEnabled();
        await schedule.click();
        const scheduled = panel.locator("[data-dynamic-compaction-scheduled]");
        await expect(scheduled).toBeVisible();
        await expect(previewBox).toHaveCount(0);
        expect(await readPreview()).toMatchObject({ held: true, scheduled: true });
        await scheduled.locator("[data-dynamic-compaction-unschedule]").click();
        await expect(scheduled).toHaveCount(0);
        expect(await readPreview()).toMatchObject({ held: true, scheduled: false });

        // 4b. "Compact now": the panel says what it did and the meter shows the next send's estimate.
        await panel.locator("[data-dynamic-compaction-open]").click();
        await expect(now).toBeEnabled();
        await now.click();
        const done = panel.locator("[data-dynamic-compaction-done]");
        await expect(done).toHaveText(
            await say(
                page,
                "dynamicSectionCompaction.compacted",
                await fmt(page, dynamicUsageTokens(estimate.sent)),
                await fmt(page, dynamicUsageTokens(estimate.compacted)),
                2,
            ),
        );
        await expect(panel.locator("[data-dynamic-compaction-refusal]")).toHaveCount(0);
        const compacted = await readPreview();
        expect(compacted).toMatchObject({ held: true, scheduled: false });
        if (!compacted.held || !compacted.manual) throw new Error(`No compaction held: ${JSON.stringify(compacted)}`);
        expect(compacted.manual.before).toEqual(estimate.sent);
        expect(compacted.manual.after).toEqual(estimate.compacted);
        await expect(dynamicBlock.locator("[data-context-meter-dynamic-compacted]")).toHaveText(
            await say(
                page,
                "dynamicSectionCompaction.meterDynamic",
                await fmt(page, Math.max(0, thirdReport.lore.cache!.tail - freed)),
                await fmt(page, freed),
            ),
        );
        await expect(meter.locator("[data-context-meter-compaction-next]")).toBeVisible();
        // The past request's own rows are not rewritten.
        await expect(meterRow("action")).toHaveText(await say(page, "dynamicSectionReport.appended", 2));
        // Opening the preview again offers no second compaction.
        await panel.locator("[data-dynamic-compaction-open]").click();
        await expect(now).toBeDisabled();
        await expect(schedule).toBeDisabled();

        // 5. The next send transmits one new snapshot, and its report says so.
        // It names all three keywords: the first turn's mention is past the scan depth by now, and a send whose
        // latest items differ from the candidate rebuilds from its own instead (`server/src/prompt/dynamicSection.ts`).
        const fourth = await send("Anything else about the dragon, the griffin and the kraken?");
        expect(fourth).not.toContain("<Update ");
        expect(fourth.split("<Active Lorebook Entries>")).toHaveLength(2);
        for (const marker of ["DRAGON-LORE", "GRIFFIN-LORE", "KRAKEN-LORE"]) {
            expect(fourth.split(marker), marker).toHaveLength(2);
        }
        const fourthSection = (await lastReport()).dynamicSection!;
        expect(fourthSection).toMatchObject({
            action: "rebuild",
            reason: "compact",
            requested: "now",
            patches: 0,
            before: estimate.sent,
            policy,
        });
        // The candidate the preview showed is what was sent.
        expect(dynamicUsageTokens(fourthSection)).toBe(dynamicUsageTokens(estimate.compacted));
        expect(fourthSection.baseTokens).toBe(estimate.compacted.baseTokens);
        await meterChip.click();
        await expect(meterRow("action")).toHaveText(await say(page, "dynamicSectionReport.compactedManual"));
        await expect(meterRow("action")).toHaveAttribute("data-dynamic-reached", "true");
        const afterTotal = fourthSection.baseTokens + fourthSection.patchTokens;
        const change = afterTotal - dynamicUsageTokens(estimate.sent);
        const compactionText = await say(
            page,
            "dynamicSectionReport.compactionValue",
            await fmt(page, dynamicUsageTokens(estimate.sent)),
            await fmt(page, afterTotal),
            `${change > 0 ? "+" : change < 0 ? "−" : "±"}${await fmt(page, Math.abs(change))}`,
            2,
        );
        await expect(meterRow("compaction")).toHaveText(compactionText);
        // The new report keys a new panel, which reads the section the fourth send committed.
        await expect(dynamicBlock.locator("[data-context-meter-dynamic-compacted]")).toHaveCount(0);
        await expect(panel.locator("[data-dynamic-compaction-done]")).toHaveCount(0);

        // 6. The prompt inspector (`src/lib/Others/PromptCacheInspectorModal.svelte`), opened from the meter's
        // cost chip (`openChatCostOverview` in `src/lib/ChatScreens/ContextMeter.svelte`).
        await closeMeter();
        await page.locator("[data-context-meter-cost-chip]").click();
        const inspector = page.locator("[data-prompt-inspector-modal]");
        const rows = inspector.locator("[data-inspector-overview] tbody tr");
        await expect(rows).toHaveCount(4);
        // Newest first: only the fourth request was compacted, on request.
        await expect(rows.first().locator("[data-overview-compacted]")).toHaveAttribute(
            "data-overview-compacted",
            "manual",
        );
        await expect(inspector.locator("[data-overview-compacted]")).toHaveCount(1);
        await rows
            .first()
            .getByRole("button", { name: await say(page, "promptInspector.compare"), exact: true })
            .click();
        const target = inspector.locator('[data-inspector-dynamic="target"]');
        const baseline = inspector.locator('[data-inspector-dynamic="baseline"]');
        await expect(target.locator('[data-dynamic-row="action"]')).toHaveText(
            await say(page, "dynamicSectionReport.compactedManual"),
        );
        await expect(target.locator('[data-dynamic-row="compaction"]')).toHaveText(compactionText);
        await expect(target.locator('[data-dynamic-row="patchCount"]')).toHaveText(
            await say(page, "dynamicSectionReport.ofLimit", await fmt(page, 0), await fmt(page, 15)),
        );
        await expect(baseline.locator('[data-dynamic-row="action"]')).toHaveText(
            await say(page, "dynamicSectionReport.appended", 2),
        );
        await expect(baseline.locator('[data-dynamic-row="compaction"]')).toHaveCount(0);

        expect(s.errors).toEqual([]);
        expect(blocked.filter((url) => !/fonts\.g|cdn\.jsdelivr/.test(url))).toEqual([]);
    } finally {
        await cleanupFixture(
            // Stop the save loop before restoring the shared records.
            () => page.goto("about:blank").then(() => undefined),
            async () => {
                const removed = await s.api(`${PROMPT_SNAPSHOTS_CHAT_PATH}/${chaId}/${chatId}`, { method: "DELETE" });
                expect([204, 503]).toContain(removed.status);
            },
            () => restoreShared(s, chaId, seeded, saved),
            () => provider.close("force"),
        );
    }
});

/** Deletes the character (when its seed may have committed) and puts the shared records back. */
async function restoreShared(
    s: PageSession,
    chaId: string,
    seeded: boolean,
    saved: Record<string, { revision: unknown; data: unknown }>,
) {
    const ops: Record<string, unknown>[] = [];
    const character = await s.api(`/api/resources/characters/${chaId}`);
    if (character.status === 200) {
        ops.push({ kind: "characters", id: chaId, baseRevision: character.body.revision, delete: true });
    } else {
        expect(seeded, "a seeded character must still be there").toBe(false);
        expect(character.status).toBe(404);
    }
    for (const kind of SHARED_KINDS) {
        if (!saved[kind]) continue;
        const current = await s.api(`/api/resources/${kind}/main`);
        expect(current.status).toBe(200);
        ops.push({ kind, id: "main", baseRevision: current.body.revision, data: saved[kind].data });
    }
    if (ops.length === 0) return;
    const result = await s.api("/api/resources/batch", { method: "POST", body: JSON.stringify({ ops }) });
    expect(result.status, JSON.stringify(result.body)).toBe(200);
}
