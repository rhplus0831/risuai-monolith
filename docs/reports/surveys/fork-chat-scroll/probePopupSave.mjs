// From the repository root: util/playwright/offline.sh pnpm exec node docs/reports/surveys/fork-chat-scroll/probePopupSave.mjs
// One JSON object per step. Chrome's reversed transcript has scrollTop === 0 at the bottom.
import { randomUUID } from "node:crypto";
import { chromium } from "playwright-core";
import {
    chromePath,
    isolateContext,
    openApp,
    openCharacterChat,
    startStack,
} from "../../../../util/playwright/stack.mjs";
import { chatBindingFixture } from "../../../../util/playwright/modelProfiles.mjs";

const scenarios = [
    { name: "popup-save-interior", popup: true, top: -600, save: true },
    { name: "inline-save-interior", popup: false, top: -600, save: true },
    { name: "popup-save-near-start", popup: true, top: -20, save: true },
    { name: "popup-close-unchanged-interior", popup: true, top: -600, save: false },
].map((s) => ({ ...s, chaId: randomUUID(), target: 12 }));
const id = (n) => "m" + String(n).padStart(2, "0");
const filler =
    "Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et " +
    "dolore magna aliqua. Ut enim ad minim veniam, quis nostrud exercitation ullamco laboris nisi ut aliquip.";
const messages = (short) =>
    Array.from({ length: 14 }, (_, i) => ({
        chatId: id(i + 1),
        saying: "",
        time: i + 1,
        role: i % 2 === 0 ? "user" : "char",
        data: Array.from(
            { length: short && i === 13 ? 1 : 20 },
            (_, p) => `[${id(i + 1)}-p${String(p).padStart(2, "0")}] **Bold** ${filler}`,
        ).join("\n\n"),
    }));

async function seed(page, stack) {
    let auth, epoch;
    page.on("request", (request) => {
        auth = request.headers()["risu-auth"] ?? auth;
        epoch = request.headers()["x-resource-epoch"] ?? epoch;
    });
    const api = async (path, init) => {
        const response = await fetch(stack.baseURL + path, {
            ...init,
            headers: { "risu-auth": auth, "x-resource-epoch": epoch, "content-type": "application/json" },
        });
        const body = await response.json();
        if (!response.ok) throw Error(`${path}: ${response.status} ${JSON.stringify(body)}`);
        return body;
    };
    await openApp(page, stack.baseURL);
    const [ui, order, models, prompts, personas] = await Promise.all(
        ["ui", "characterOrder", "modelPresets", "presets", "personas"].map((kind) =>
            api(`/api/resources/${kind}/main`),
        ),
    );
    epoch = ui.epoch ?? epoch;
    await api("/api/resources/batch", {
        method: "POST",
        body: JSON.stringify({
            ops: [
                {
                    kind: "ui",
                    id: "main",
                    baseRevision: ui.revision,
                    data: {
                        ...ui.data,
                        didFirstSetup: true,
                        clickToEdit: true,
                        disableAutoPopupMessageEditor: false,
                    },
                },
                ...scenarios.map(({ chaId, name }) => ({
                    kind: "characters",
                    id: chaId,
                    baseRevision: null,
                    data: { chaId, name, type: "character", firstMessage: "Greetings.", viewScreen: "none" },
                })),
                {
                    kind: "characterOrder",
                    id: "main",
                    baseRevision: order.revision,
                    data: [...order.data, ...scenarios.map((s) => s.chaId)],
                },
            ],
            chats: scenarios.map(({ chaId, name }) => ({
                characterId: chaId,
                chatId: "c",
                baseRevision: null,
                ops: [
                    {
                        op: "create",
                        chat: {
                            id: "c",
                            name: "Scroll",
                            note: "",
                            localLore: [],
                            ...chatBindingFixture(models, prompts, personas),
                            message: messages(name === "short"),
                        },
                    },
                ],
            })),
        }),
    });
}

// Keep node references after the opening mask clears to distinguish a body swap from a Chat remount.
function installMeasurements(targetId) {
    const card = document.querySelector(`.risu-chat[data-chat-id="${targetId}"]`);
    const row = card.closest(".chat-message-container");
    const list = row.parentElement;
    const scroller = list.parentElement;
    const newest = list.querySelector(".chat-message-container");
    const round = (n) => Math.round(n * 10) / 10;
    const height = (el) => (el ? round(el.getBoundingClientRect().height) : null);
    const area = () => row.querySelector(".message-edit-area");
    const where = () => {
        const view = scroller.getBoundingClientRect();
        const style = getComputedStyle(row);
        const editor = area();
        let mark = null;
        for (const p of list.querySelectorAll(".chattext p")) {
            // Off-screen contained rows do not need to be laid out to find a visible marker.
            const r = p.closest(".chat-message-container").getBoundingClientRect();
            if (r.bottom <= view.top || r.top >= view.bottom) continue;
            const rect = p.getBoundingClientRect();
            const id = /\[(m\d+-p\d+)\]/.exec(p.textContent)?.[1];
            if (!id || rect.height <= 0 || rect.bottom <= view.top + 1 || rect.top >= view.bottom) continue;
            if (!mark || rect.top < mark.y) mark = { id, y: rect.top };
        }
        // Inside the field, use Chrome's native caret hit-test. A textarea has no rendered
        // <p> elements, so a DOM-only reading would skip to the next message.
        let sourceOffset = null;
        if (editor) {
            const rect = editor.getBoundingClientRect();
            const css = getComputedStyle(editor);
            const y = view.top + 1;
            if (rect.top < y && rect.bottom > y) {
                const x = rect.left + editor.clientLeft + parseFloat(css.paddingLeft) + 2;
                const caret = document.caretPositionFromPoint(x, y);
                if (caret?.offsetNode !== editor) throw Error("Top edge of the editor could not be hit-tested");
                sourceOffset = caret.offset;
                const start = editor.value.lastIndexOf("[m", sourceOffset);
                const id = /^\[(m\d+-p\d+)\]/.exec(editor.value.slice(start))?.[1];
                if (!id) throw Error("No source paragraph at the editor caret");
                mark = { id, y: null };
            } else if (editor.scrollTop === 0) {
                const top = rect.top + editor.clientTop + parseFloat(css.paddingTop);
                const id = /^\[([^\]]+)\]/.exec(editor.value)?.[1];
                if (id && top >= view.top && top < view.bottom && (!mark || top < mark.y)) mark = { id, y: top };
            }
        }
        return {
            scrollTop: round(scroller.scrollTop),
            view: round(view.height),
            scrollHeight: scroller.scrollHeight,
            reading: mark ? mark.id : null,
            readingY: mark?.y != null ? round(mark.y - view.top) : null,
            sourceOffset,
            newestTop: round(newest.getBoundingClientRect().top - view.top),
            rowTop: round(row.getBoundingClientRect().top - view.top),
            rowH: height(row),
            bodyH: height(row.querySelector(".chattext")),
            areaH: height(editor),
            areaTop: editor ? round(editor.getBoundingClientRect().top - view.top) : null,
            areaScrollTop: editor?.scrollTop ?? null,
            areaScrollHeight: editor?.scrollHeight ?? null,
            areaStyleHeight: editor?.style.height ?? null,
            sameCard: card.isConnected,
            minHeight: style.minHeight,
            far: row.classList.contains("far"),
            contentVisibility: style.contentVisibility,
            contain: style.contain,
            intrinsic: style.containIntrinsicBlockSize,
            anchor: getComputedStyle(scroller).overflowAnchor,
        };
    };
    function hitPoint(selector) {
        const el = row.querySelector(selector);
        const rect = el.getBoundingClientRect();
        const view = scroller.getBoundingClientRect();
        const x = Math.round((rect.left + rect.right) / 2);
        const from = Math.ceil(Math.max(view.top, rect.top) + 2);
        const to = Math.floor(Math.min(view.bottom, rect.bottom) - 2);
        for (let y = Math.round((from + to) / 2); y >= from && y <= to; y--) {
            if (el.contains(document.elementFromPoint(x, y))) return { x, y };
        }
        for (let y = from; y <= to; y++) {
            if (el.contains(document.elementFromPoint(x, y))) return { x, y };
        }
        throw Error(`No visible point on ${selector} in ${targetId}: ${JSON.stringify(where())}`);
    }
    window.editorProbe = { row, newest, scroller, where, hitPoint, area };
}

async function frames(page, count = 3) {
    await page.evaluate(async (count) => {
        for (let i = 0; i < count; i++) await new Promise(requestAnimationFrame);
    }, count);
}

// Remove only trailing paragraphs so row-top restoration can preserve the marked passage.
async function run(page, scenario) {
    const { name, chaId, target, popup, top, save } = scenario;
    const log = (step, data) => console.log(JSON.stringify({ scenario: name, step, ...data }));
    const check = (expectation, received, expected, tolerance = 0) => {
        const pass = tolerance ? Math.abs(received - expected) <= tolerance : received === expected;
        log("assert", { expectation, result: pass ? "PASS" : "FAIL", expected, received, tolerance });
        if (!pass) process.exitCode = 1;
    };
    await page.evaluate(async (popup) => {
        const { settings } = await import("/src/ts/storage/settingsViews.svelte.ts");
        settings.ui.disableAutoPopupMessageEditor = !popup;
    }, popup);
    await openCharacterChat(page, chaId);
    await page.waitForFunction(
        () =>
            document.querySelectorAll('.risu-chat[data-chat-id^="m"] .chattext p').length === 280 &&
            !document.querySelector(".chat-row-pending, .chat-row-held"),
    );
    await page.evaluate(installMeasurements, id(target));
    await frames(page);
    const point = await page.evaluate(() => {
        const r = window.editorProbe.scroller.getBoundingClientRect();
        window.wheelDelivered = new Promise((resolve) =>
            window.editorProbe.scroller.addEventListener("wheel", resolve, { once: true }),
        );
        return { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 };
    });
    await page.mouse.move(point.x, point.y);
    await page.mouse.wheel(0, -1);
    await page.evaluate(() => window.wheelDelivered.then(() => true));
    await frames(page);
    await page.evaluate((top) => {
        const { row, scroller } = window.editorProbe;
        scroller.scrollTop += row.getBoundingClientRect().top - scroller.getBoundingClientRect().top - top;
    }, top);
    await frames(page);
    const before = await page.evaluate(() => window.editorProbe.where());
    const mark = before.reading;
    const measure = () =>
        page.evaluate((mark) => {
            const { scroller, where } = window.editorProbe;
            const p = [...scroller.querySelectorAll(".chattext p")].find((p) => p.textContent.includes(`[${mark}]`));
            return {
                ...where(),
                markedPassage: mark,
                markedOffset: p
                    ? Math.round((p.getBoundingClientRect().top - scroller.getBoundingClientRect().top) * 10) / 10
                    : null,
            };
        }, mark);
    log("before", await measure());
    check("target row is taller than viewport", before.rowH > before.view, true);
    const hit = await page.evaluate(() => window.editorProbe.hitPoint(".chattext"));
    await page.mouse.click(hit.x, hit.y);
    const rowField = page.locator(`.risu-chat[data-chat-id="${id(target)}"] textarea.message-edit-area`);
    if (popup) await page.getByRole("heading", { name: "Popup Editor", exact: true }).waitFor();
    else await rowField.waitFor();
    await frames(page);
    log("editing", await measure());
    const field = popup
        ? page.getByRole("heading", { name: "Popup Editor", exact: true }).locator("../..").locator("textarea")
        : rowField;
    const original = messages(false)[target - 1].data;
    const expected = save ? original.split("\n\n").slice(0, 16).join("\n\n") : original;
    if (save) {
        await field.fill(expected);
        log("field-filled", {
            expectedLength: expected.length,
            actualLength: (await field.inputValue()).length,
            actualParagraphs: (await field.inputValue()).split("\n\n").length,
        });
        await page.waitForFunction(
            (expected) => {
                const heading = [...document.querySelectorAll("h2")].find((h) => h.textContent === "Popup Editor");
                const field = heading?.parentElement.parentElement.querySelector("textarea");
                return !field || field.value === expected;
            },
            expected,
            { timeout: 5000 },
        );
    }
    log("before-close", await measure());
    if (popup) await page.getByRole("button", { name: "X", exact: true }).click();
    else {
        const savePoint = await page.evaluate(() => window.editorProbe.hitPoint(".button-icon-edit"));
        await page.mouse.click(savePoint.x, savePoint.y);
    }
    await page.waitForFunction(
        () =>
            !window.editorProbe.area() &&
            window.editorProbe.row.querySelector(".chattext p") &&
            !window.editorProbe.row.style.minHeight,
    );
    await frames(page, 5);
    const after = await measure();
    log("after", after);
    const stored = await page.evaluate(
        async ({ chaId, targetId }) => {
            const { findChat } = await import("/src/ts/storage/chatStore.svelte.ts");
            return findChat({ chaId, chatId: "c" }).message.find((m) => m.chatId === targetId).data;
        },
        { chaId, targetId: id(target) },
    );
    log("stored", {
        expectedLength: expected.length,
        actualLength: stored.length,
        paragraphs: stored.split("\n\n").length,
        prefix: stored.slice(0, 80),
        suffix: stored.slice(-80),
    });
    check("stored text matches editor contents", stored === expected, true);
    if (save) check("saved row is shorter", after.rowH < before.rowH, true);
    check("closing restores the marked passage offset", after.markedOffset, before.readingY, 2);
}

const stack = await startStack({ serverPort: 6331, vitePort: 5431 });
let browser;
try {
    browser = await chromium.launch({ executablePath: chromePath, headless: true });
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await isolateContext(context);
    await context.addInitScript(() => localStorage.setItem("risu-popup-editor-monaco", "false"));
    const page = await context.newPage();
    page.on("pageerror", (error) => console.error(error));
    console.log(JSON.stringify({ step: "browser", version: browser.version(), viewport: page.viewportSize() }));
    await seed(page, stack);
    for (const scenario of scenarios) await run(page, scenario);
} finally {
    try {
        await browser?.close();
    } finally {
        await stack.stop();
    }
}
