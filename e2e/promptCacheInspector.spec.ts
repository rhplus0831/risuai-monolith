import { expect, test, type Page } from "./fixtures";
import { openApp } from "../util/playwright/stack.mjs";
import {
    PROMPT_SNAPSHOTS_CHAT_PATH,
    PROMPT_SNAPSHOTS_PATH,
    type ChatPromptSnapshotsResponse,
    type PromptSnapshotRecord,
} from "../shared/promptSnapshots.ts";

// Sizes of the diff tab in `src/lib/Others/PromptCacheInspectorModal.svelte`. The component test runs in
// happy-dom, which computes no layout, so a card squeezed by its flex column is only visible here.

const CHA_ID = "inspector-layout-character";
const CHAT_ID = "inspector-layout-chat";
const TURNS = 14;
const CHANGED_TURN = 2;

function wireBody(changedLine: string): string {
    const messages = Array.from({ length: TURNS }, (_, turn) => ({
        role: turn % 2 === 0 ? "user" : "assistant",
        content: Array.from({ length: 12 + turn * 3 }, (_, line) =>
            turn === CHANGED_TURN && line === 4 ? changedLine : `turn ${turn + 1} line ${line + 1}`,
        ).join("\n"),
    }));
    return JSON.stringify({ model: "layout-model", messages });
}

function snapshot(id: string, createdAt: number, body: string): PromptSnapshotRecord {
    return {
        id,
        requestId: id,
        jobId: null,
        chaId: CHA_ID,
        chatId: CHAT_ID,
        messageId: null,
        messageIndex: null,
        replyPreview: `reply of ${id}`,
        modelId: "layout-model",
        provider: "OpenAI",
        endpoint: "https://provider.invalid/v1/chat/completions",
        createdAt,
        usage: {
            inputTokens: 40_000,
            uncachedInputTokens: 21_000,
            cacheReadTokens: 19_000,
            outputTokens: 3_500,
            totalTokens: 43_500,
            source: "provider",
        },
        cost: null,
        hasWireBody: true,
        wireBodyBytes: body.length,
        truncated: false,
        wireBody: body,
    };
}

const records = [
    snapshot("layout-1", 10_000, wireBody("the line as first sent")),
    snapshot("layout-2", 70_000, wireBody("the line after an edit")),
];

const list: ChatPromptSnapshotsResponse = {
    chaId: CHA_ID,
    chatId: CHAT_ID,
    items: records.map(({ wireBody: _body, ...summary }) => summary),
    totals: {
        turns: 2,
        turnsWithUsage: 2,
        turnsWithCacheReport: 2,
        turnsWithSnapshot: 2,
        inputTokens: 80_000,
        uncachedInputTokens: 42_000,
        cacheReadTokens: 38_000,
        cacheWriteTokens: 0,
        outputTokens: 7_000,
        reasoningTokens: 0,
        totalTokens: 87_000,
        totalUsd: 0,
        savedUsd: 0,
        avgCacheHitRate: 0.475,
    },
};

// `openPromptInspector` in `src/ts/promptInspector.svelte.ts` is what the context meter and the alert call.
async function openDiffTab(page: Page, viewport: { width: number; height: number }) {
    await page.setViewportSize(viewport);
    await page.route(`**${PROMPT_SNAPSHOTS_PATH}/**`, async (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path.startsWith(`${PROMPT_SNAPSHOTS_CHAT_PATH}/`)) {
            await route.fulfill({ json: list });
            return;
        }
        const record = records.find((entry) => path === `${PROMPT_SNAPSHOTS_PATH}/${entry.id}`);
        await (record ? route.fulfill({ json: record }) : route.fulfill({ status: 404, json: { error: "missing" } }));
    });
    await page.evaluate(
        async ({ chaId, chatId }) => {
            const { openPromptInspector } = await import("/src/ts/promptInspector.svelte.ts");
            openPromptInspector({ chatRef: { chaId, chatId }, tab: "diff" });
        },
        { chaId: CHA_ID, chatId: CHAT_ID },
    );
    // The default filter shows the changed turn and every turn after it.
    await expect(page.locator("[data-diff-row-index]")).toHaveCount(TURNS - CHANGED_TURN);
}

function measure(page: Page) {
    return page.evaluate(() => {
        const one = (selector: string) => document.querySelector<HTMLElement>(selector)!;
        const overflows = (el: HTMLElement) => el.scrollHeight > el.clientHeight + 1;
        const body = one("[data-inspector-body]");
        const segments = one("[data-inspector-segments]");
        const cards = one("[data-inspector-cards]");
        return {
            rem: parseFloat(getComputedStyle(document.documentElement).fontSize),
            // An `overflow-hidden` card shorter than its content hides part of its header or text.
            cutCards: [...cards.querySelectorAll<HTMLElement>("[data-diff-row-index]")]
                .filter(overflows)
                .map((card) => card.dataset.diffRowIndex),
            bodyScrolls: overflows(body),
            segmentsScroll: overflows(segments),
            cardsScroll: overflows(cards),
            segmentsHeight: segments.getBoundingClientRect().height,
            cardsHeight: cards.getBoundingClientRect().height,
        };
    });
}

/** Distance from the bottom of `selector` up to the bottom edge of the body's content box. */
function gapToBodyEnd(page: Page, selector: string) {
    return page.evaluate((selector) => {
        const body = document.querySelector<HTMLElement>("[data-inspector-body]")!;
        const end = body.getBoundingClientRect().bottom - parseFloat(getComputedStyle(body).paddingBottom);
        return [...document.querySelectorAll(selector)].map((el) => end - el.getBoundingClientRect().bottom);
    }, selector);
}

/** Clicks the last segment of the list and waits for its card to lie inside `scroller`. */
async function expectLastSegmentShown(page: Page, scroller: string) {
    const segment = page.locator("[data-inspector-segment]").last();
    const index = await segment.getAttribute("data-inspector-segment");
    await segment.click();
    await expect
        .poll(() =>
            page.evaluate(
                ({ scroller, index }) => {
                    const frame = document.querySelector(scroller)!.getBoundingClientRect();
                    const card = document.querySelector(`[data-diff-row-index="${index}"]`)!.getBoundingClientRect();
                    return card.top >= frame.top - 1 && card.bottom <= frame.bottom + 1;
                },
                { scroller, index },
            ),
        )
        .toBe(true);
}

test.beforeEach(async ({ page, baseURL }) => {
    await openApp(page, baseURL!);
});

test("on a wide window the diff columns fill the body and scroll on their own", async ({ page }) => {
    await openDiffTab(page, { width: 1440, height: 900 });

    const sizes = await measure(page);
    expect(sizes.cutCards).toEqual([]);
    expect(sizes.cardsScroll).toBe(true);
    expect(sizes.bodyScrolls).toBe(false);
    for (const gap of await gapToBodyEnd(page, "[data-inspector-segments], [data-inspector-cards]")) {
        expect(Math.abs(gap)).toBeLessThanOrEqual(1);
    }
    await expectLastSegmentShown(page, "[data-inspector-cards]");

    await page.locator('[data-inspector-mode="raw"]').click();
    const raw = page.locator("[data-inspector-raw]");
    await expect(raw).toHaveCount(2);
    expect(await raw.evaluateAll((panes) => panes.map((pane) => pane.scrollHeight > pane.clientHeight + 1))).toEqual([
        true,
        true,
    ]);
    expect(await page.locator("[data-inspector-body]").evaluate((el) => el.scrollHeight > el.clientHeight + 1)).toBe(
        false,
    );
    // Each pane ends at its panel's bottom border.
    for (const gap of await gapToBodyEnd(page, "[data-inspector-raw]")) {
        expect(gap).toBeGreaterThanOrEqual(0);
        expect(gap).toBeLessThanOrEqual(2);
    }
});

test("the jump to the first break leaves the raw view and scrolls to that card", async ({ page }) => {
    await openDiffTab(page, { width: 1440, height: 900 });
    // With every segment listed, the changed turn starts below the visible part of the column.
    await page.locator('[data-inspector-filter="all"]').click();
    await expect(page.locator("[data-diff-row-index]")).toHaveCount(TURNS + 1);
    const shown = () =>
        page.evaluate(() => {
            const frame = document.querySelector("[data-inspector-cards]")?.getBoundingClientRect();
            const card = document.querySelector('[data-diff-status="first_break"]')?.getBoundingClientRect();
            return Boolean(frame && card && card.top >= frame.top - 1 && card.top < frame.bottom);
        });
    expect(await shown()).toBe(false);

    await page.locator('[data-inspector-mode="raw"]').click();
    await expect(page.locator("[data-inspector-raw]")).toHaveCount(2);
    await page.locator("[data-cache-diagnosis] button").click();
    await expect.poll(shown).toBe(true);
});

test("on a wide but short window the diff columns keep a minimum height and the body scrolls", async ({ page }) => {
    await openDiffTab(page, { width: 1280, height: 560 });

    const sizes = await measure(page);
    expect(sizes.cutCards).toEqual([]);
    expect(sizes.cardsScroll).toBe(true);
    expect(sizes.bodyScrolls).toBe(true);
    expect(sizes.cardsHeight).toBeGreaterThanOrEqual(24 * sizes.rem - 1);
    expect(sizes.segmentsHeight).toBeGreaterThanOrEqual(24 * sizes.rem - 1);

    // Scrolled to its end, the body still shows its padding under the columns.
    await page.locator("[data-inspector-body]").evaluate((el) => el.scrollTo(0, el.scrollHeight));
    for (const gap of await gapToBodyEnd(page, "[data-inspector-segments], [data-inspector-cards]")) {
        expect(Math.abs(gap)).toBeLessThanOrEqual(1);
    }
});

test("on a narrow window the cards flow in the body under a short segment list", async ({ page }) => {
    await openDiffTab(page, { width: 390, height: 844 });

    const sizes = await measure(page);
    expect(sizes.cutCards).toEqual([]);
    expect(sizes.cardsScroll).toBe(false);
    expect(sizes.bodyScrolls).toBe(true);
    expect(sizes.segmentsScroll).toBe(true);
    expect(sizes.segmentsHeight).toBeLessThanOrEqual(12 * sizes.rem + 1);
    await expectLastSegmentShown(page, "[data-inspector-body]");
});
