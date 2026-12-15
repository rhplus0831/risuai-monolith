import { startProvider, type LoopbackProvider } from "./tests/provider";
import { randomUUID } from "node:crypto";
import { expect, test, type BrowserContext } from "./fixtures";
import { pageSession, type PageSession as Session } from "./tests/pageSession";
import { chatBindingFixture, modelFixtureOps } from "../util/playwright/modelProfiles.mjs";
import { isolateContext, openCharacterChat } from "../util/playwright/stack.mjs";

// The Draft card of `src/lib/ChatScreens/DefaultChatScreen.svelte` in a real layout, with a fixed composer.
// - A chat with a Draft hook and nothing to review shows the main box alone. Typed text turns Send into
//   Create Draft.
// - A running hook displays the card directly above the main box, inside the same fixed block. The finished
//   Draft takes focus and names its hook.
// - Discard hides the card, keeps the main text and returns focus to the main box.
// - Send Draft sends the reviewed text, hides the card and returns focus to the main box.
// The provider is a local mock: a request carrying the main box's text is the hook's, any other the chat's.
// The character is deleted and the changed records restored at the end.

const ROUGH = "rough note for the draft card";
const DRAFT = "Polished line for the draft card.";
const REPLY = "Reply to the polished line.";

let provider: LoopbackProvider | undefined;
let providerUrl = "";
/** The provider requests that carried the main box's text. */
let hookRequests = 0;
/** Holds the hook's answer so the running state can be read. */
let releaseHook: () => void = () => {};
let heldHook: Promise<void> = Promise.resolve();

test.beforeAll(async () => {
    provider = await startProvider(async (req, res) => {
        const parts: Buffer[] = [];
        for await (const chunk of req) parts.push(chunk as Buffer);
        const body = JSON.parse(Buffer.concat(parts).toString() || "{}");
        const hook = JSON.stringify(body.messages ?? body).includes(ROUGH);
        if (hook) {
            hookRequests++;
            await heldHook;
            if (res.destroyed) return;
        }
        const content = hook ? DRAFT : REPLY;
        if (body.stream === true) {
            res.writeHead(200, { "content-type": "text/event-stream" });
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`);
            res.write("data: [DONE]\n\n");
            res.end();
            return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content } }] }));
    });
    providerUrl = `${provider.origin}/v1/chat/completions`;
});

test.afterAll(async () => {
    releaseHook();
    await provider?.close("force");
});

async function session(context: BrowserContext, baseURL: string): Promise<Session> {
    await isolateContext(context);
    const page = await context.newPage();
    return pageSession(page, baseURL);
}

const blank = (chaId: string, name: string) => ({
    name,
    firstMessage: "",
    desc: "",
    notes: "",
    chatFolders: [],
    emotionImages: [],
    bias: [],
    viewScreen: "none",
    globalLore: [],
    chaId,
    type: "character",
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

/** Undoes the seed; set once it is stored. */
let undoSeed: (() => Promise<void>) | null = null;

test.afterEach(async () => {
    // A failed test can leave a request held, and the store refuses to delete a generating character.
    releaseHook();
    provider?.closeAllConnections();
    await expect(async () => undoSeed?.()).toPass({ timeout: 20_000 });
    undoSeed = null;
});

/** Seeds one bound chat whose Draft hook is the store's first, a fixed composer, and the mock provider. */
async function seed(s: Session) {
    await s.open();
    // Settle boot's writes and leave the app so its save loop cannot race the API seed revisions.
    const hook = await s.page.evaluate(async () => {
        const { flushResources } = await import("/src/ts/storage/resourceSync.svelte.ts");
        const { settings } = await import("/src/ts/storage/settingsViews.svelte.ts");
        await flushResources();
        const found = (settings.inputHooks ?? []).find((entry) => entry.type === "draft");
        return found ? { id: found.id, name: found.name } : null;
    });
    expect(hook, "the store lists a Draft hook, as the default list does").not.toBeNull();
    await s.page.goto("about:blank");
    const ui = (await s.api("/api/resources/ui/main")).body;
    s.setEpoch(ui.epoch);
    const order = (await s.api("/api/resources/characterOrder/main")).body;
    const modelPresets = (await s.api("/api/resources/modelPresets/main")).body;
    const modelProfiles = (await s.api("/api/resources/modelProfiles/main")).body;
    const presets = (await s.api("/api/resources/presets/main")).body;
    const personas = (await s.api("/api/resources/personas/main")).body;
    const restore = { ui: ui.data, modelPresets: modelPresets.data, modelProfiles: modelProfiles.data };
    const chaId = randomUUID();
    const model = { aiModel: "reverse_proxy", forceReplaceUrl: providerUrl, customProxyRequestModel: "mock" };
    const seeded = await s.api("/api/resources/batch", {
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
                        useLegacyGUI: true,
                        useAutoSuggestions: false,
                        fixedChatTextarea: true,
                    },
                },
                ...modelFixtureOps(model, modelPresets, modelProfiles),
                { kind: "characters", id: chaId, baseRevision: null, data: blank(chaId, `Draft ${chaId.slice(0, 6)}`) },
                {
                    kind: "characterOrder",
                    id: "main",
                    baseRevision: order.revision,
                    data: [...(Array.isArray(order.data) ? order.data : []), chaId],
                },
            ],
            chats: [
                {
                    characterId: chaId,
                    chatId: "a",
                    baseRevision: null,
                    ops: [
                        {
                            op: "create",
                            chat: {
                                id: "a",
                                name: "A",
                                fmIndex: -1,
                                // A send runs only with a complete binding.
                                ...chatBindingFixture(modelPresets, presets, personas),
                                draftHookId: hook!.id,
                                message: [
                                    { role: "user", data: "seeded question", chatId: "a-m0" },
                                    { role: "char", data: "seeded answer", chatId: "a-m1" },
                                ],
                            },
                        },
                    ],
                },
            ],
        }),
    });
    expect(seeded.status, JSON.stringify(seeded.body)).toBe(200);
    undoSeed = async () => {
        const record = (await s.api(`/api/resources/characters/${chaId}`)).body;
        const ops: unknown[] = [{ kind: "characters", id: chaId, baseRevision: record.revision, delete: true }];
        for (const kind of ["ui", "modelPresets", "modelProfiles"] as const) {
            const now = (await s.api(`/api/resources/${kind}/main`)).body;
            ops.push({ kind, id: "main", baseRevision: now.revision, data: restore[kind] });
        }
        const removed = await s.api("/api/resources/batch", { method: "POST", body: JSON.stringify({ ops }) });
        expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    };
    return { chaId, hook: hook! };
}

/** The stored chat's messages (role and text). */
async function stored(s: Session, characterId: string): Promise<string[]> {
    const read = await s.api("/api/resources/read", {
        method: "POST",
        body: JSON.stringify({ chats: [{ characterId, id: "a" }] }),
    });
    return read.body.chats[0].data.message.map((entry: any) => `${entry.role}:${entry.data}`);
}

test("the Draft card shows only with a Draft to review, above the main box of the fixed composer", async ({
    context,
    baseURL,
}) => {
    const s = await session(context, baseURL!);
    const { chaId, hook } = await seed(s);
    await s.open();
    const page = s.page;
    await openCharacterChat(page, chaId);
    await expect(page.locator(".risu-chat[data-chat-id='a-m1']")).toBeVisible({ timeout: 20_000 });
    const labels = await page.evaluate(async () => {
        const { draft, makeDraft, remakeDraft, discardDraft, sendDraft, runningDraft } = (
            await import("/src/lang/index.ts")
        ).language.inputHooks;
        return { draft, makeDraft, remakeDraft, discardDraft, sendDraft, runningDraft };
    });
    const main = page.locator("textarea.text-input-area");
    const draftBox = page.locator("#messageInputDraft");
    const card = page.locator("section", { has: draftBox });
    const send = page.locator("button.button-icon-send");
    const stop = page.locator('button[aria-labelledby="cancel"]');

    // Nothing to review: the mounted card is not displayed and Send is the ordinary Send.
    await expect(main).toBeVisible();
    await expect(draftBox).toBeAttached();
    await expect(card).toBeHidden();
    expect(await send.getAttribute("aria-label")).toBeNull();
    await main.fill(ROUGH);
    await expect(send).toHaveAttribute("aria-label", labels.makeDraft);
    await expect(send).toHaveText(labels.makeDraft);
    await expect(card).toBeHidden();

    // A running hook displays the card between the status row and the main box, inside the fixed block.
    heldHook = new Promise<void>((resolve) => (releaseHook = resolve));
    await send.click();
    await expect.poll(() => hookRequests, { timeout: 30_000 }).toBe(1);
    await expect(card).toBeVisible();
    await expect(draftBox).toHaveAttribute("placeholder", labels.runningDraft);
    const layout = await page.evaluate(() => {
        const fixedBlock = (node: Element | null) => {
            while (node && getComputedStyle(node).position !== "sticky") node = node.parentElement;
            return node;
        };
        const mainBox = document.querySelector("textarea.text-input-area")!;
        const cardBox = document.querySelector("#messageInputDraft")!.closest("section")!;
        const menuButton = document.querySelector("svg.lucide-menu")!.closest("button")!;
        const cardRect = cardBox.getBoundingClientRect();
        return {
            sameFixedBlock: fixedBlock(cardBox) !== null && fixedBlock(cardBox) === fixedBlock(mainBox),
            gap: mainBox.getBoundingClientRect().top - cardRect.bottom,
            // The card spans the composer row: from the main box's left edge to the menu button's right edge.
            left: cardRect.left - mainBox.getBoundingClientRect().left,
            right: menuButton.getBoundingClientRect().right - cardRect.right,
        };
    });
    expect(layout.sameFixedBlock).toBe(true);
    expect(layout.gap).toBeGreaterThanOrEqual(0);
    expect(layout.gap).toBeLessThan(24);
    expect(Math.abs(layout.left)).toBeLessThan(1);
    expect(Math.abs(layout.right)).toBeLessThan(1);

    // The finished Draft takes focus, so the send key sends it.
    releaseHook();
    await expect(draftBox).toHaveValue(DRAFT, { timeout: 20_000 });
    await expect(stop).toHaveCount(0);
    await expect(draftBox).toBeFocused();
    await expect(card.locator("label")).toHaveText(`${labels.draft} · ${hook.name}`);
    await expect(send).toHaveAttribute("aria-label", labels.remakeDraft);
    await expect(send).toHaveText("");

    // Discard keeps the hook's source text and hides the card.
    await card.getByRole("button", { name: labels.discardDraft }).click();
    await expect(card).toBeHidden();
    await expect(main).toHaveValue(ROUGH);
    await expect(main).toBeFocused();

    // Send Draft sends the reviewed text, not the main box's.
    heldHook = Promise.resolve();
    await send.click();
    await expect(draftBox).toHaveValue(DRAFT, { timeout: 20_000 });
    await expect(stop).toHaveCount(0);
    await card.getByRole("button", { name: labels.sendDraft }).click();
    await expect(card).toBeHidden();
    await expect(main).toHaveValue("");
    await expect(main).toBeFocused();
    await expect
        .poll(() => stored(s, chaId), { timeout: 30_000 })
        .toEqual(["user:seeded question", "char:seeded answer", `user:${DRAFT}`, `char:${REPLY}`]);
    expect(hookRequests).toBe(2);
    expect(s.errors).toEqual([]);
});
