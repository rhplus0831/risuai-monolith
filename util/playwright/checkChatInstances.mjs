// Real-browser plugin chat instances: a v3 plugin with `chatInstances` and an instance-local guard
// key gets one sandbox per generating chat beside its main instance, and a job the tab created runs
// its hooks there, against a loopback streaming model.
// Usage: node util/playwright/checkChatInstances.mjs
// Prefer: util/playwright/offline.sh node util/playwright/checkChatInstances.mjs
// Optional: SERVER_PORT=6291 VITE_PORT=5391 DEBUG=1 (ports must be free).
// The fixture plugin keeps the assumptions of a plugin written for one page and one visible chat:
// a detached initializer registers its hooks after the top-level script returned; a setting and a
// button under fixed ids, unregistered on unload; a random startup token in a guard key, acted on
// only while the stored token is its own; a reply acted on only when its chat is the current
// location; a chat listener that returns at once and commits its marker from a timer, retried
// until the reply's lock is released. Sends start from page code (`sendChat` with a target), so
// two chats generate at once and the tab can show a third.
// Measurements (MEASURE lines): a chat instance's start to readiness (`chatInstanceReady`: hooks
// registered) and to its top-level script's settle, by direct `ensureChatInstances` calls and as
// seen during the first concurrent send; Chrome's process memory (`SystemInfo.getProcessInfo`,
// `/proc/<pid>/status` and `smaps_rollup`) with zero, one and four chat instances alive, after the
// second client closed, so every renderer process left belongs to the measured tab.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import http from "node:http";
import { createServer } from "node:net";
import { chromium } from "playwright-core";
import { chatBindingFixture, modelFixtureOps, promptFixture } from "./modelProfiles.mjs";
import {
    chromePath,
    isolateContext,
    openApp,
    openCharacterChat,
    pluginFixtureOp,
    startStack,
    unexpectedEgress,
} from "./stack.mjs";

const names = [
    "two-chats-at-once",
    "later-client-keeps-guard",
    "marker-while-third-chat-shown",
    "ui-after-disposal",
    "no-native-dialog",
];
const pluginName = "BrowserChatInstances";
const guardKey = "browser-chat-instances:active-instance";
const settingName = "Chat instances check setting";
const buttonName = "Chat instances check button";
const markerPrefix = "[chat-instance-marker:";
const pluginScript = `//@name ${pluginName}
//@api 3.0
const GUARD_KEY = ${JSON.stringify(guardKey)};
const SETTING_ID = "browser-chat-instances-setting";
const BUTTON_ID = "browser-chat-instances-button";
const token = crypto.randomUUID();
const state = globalThis.__chatInstances = {
    token, ready: false, captured: [], listened: [], acted: [], skipped: [], settingClicks: 0, buttonClicks: 0,
};
await risuai.pluginStorage.setItem(GUARD_KEY, token);
risuai.registerSetting(${JSON.stringify(settingName)}, () => { state.settingClicks++; }, "", "none", SETTING_ID);
risuai.registerButton(
    { name: ${JSON.stringify(buttonName)}, icon: "<span>${buttonName}</span>", iconType: "html", location: "action", id: BUTTON_ID },
    () => { state.buttonClicks++; },
);
risuai.onUnload(async () => {
    await risuai.unregisterUIPart(SETTING_ID);
    await risuai.unregisterUIPart(BUTTON_ID);
    await risuai.log("unloaded " + token);
});
const guardHeld = async () => (await risuai.pluginStorage.getItem(GUARD_KEY)) === token;
async function location() {
    try {
        return { characterIndex: await risuai.getCurrentCharacterIndex(), chatIndex: await risuai.getCurrentChatIndex() };
    } catch {
        return null;
    }
}
const place = (at) => at.characterIndex + ":" + at.chatIndex;
async function commit(reply, attempt) {
    const here = await location();
    const gate = { guard: await guardHeld(), here, captured: state.captured.includes(place(reply)) };
    if (!gate.guard || !here || place(here) !== place(reply) || !gate.captured) {
        state.skipped.push({ ...reply, ...gate, reason: "gate" });
        return;
    }
    const mark = ${JSON.stringify(markerPrefix)} + token + "]";
    const chat = await risuai.getChatFromIndex(reply.characterIndex, reply.chatIndex);
    const message = chat?.message.find((row) => row.chatId === reply.messageId);
    if (!chat || chat.id !== reply.chatId || !message) {
        state.skipped.push({ ...reply, reason: "missing" });
        return;
    }
    if (!message.data.includes(mark)) {
        message.data += "\\n" + mark;
        await risuai.setChatToIndex(reply.characterIndex, reply.chatIndex, chat);
    }
    const after = await risuai.getChatFromIndex(reply.characterIndex, reply.chatIndex);
    if (after?.message.find((row) => row.chatId === reply.messageId)?.data.includes(mark)) {
        state.acted.push({ ...reply, attempt, at: Date.now() });
    } else if (attempt >= 80) {
        state.skipped.push({ ...reply, reason: "still locked" });
    } else {
        setTimeout(() => void commit(reply, attempt + 1), 250);
    }
}
async function initialize() {
    await new Promise((resolve) => setTimeout(resolve, 50));
    await risuai.addRisuReplacer("beforeRequest", async (messages) => {
        const here = await location();
        if (here && (await guardHeld())) state.captured.push(place(here));
        return messages;
    });
    await risuai.addRisuChatListener("output", ({ chat, characterIndex, chatIndex, messageIndex }) => {
        const reply = { chatId: chat.id, messageId: chat.message[messageIndex]?.chatId, characterIndex, chatIndex, at: Date.now() };
        state.listened.push(reply);
        setTimeout(() => void commit(reply, 1), 200);
    });
    state.ready = true;
}
void initialize();
`;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(label, read, predicate = Boolean, timeout = 45_000) {
    let last;
    for (const end = Date.now() + timeout; Date.now() < end;) {
        last = await read();
        if (predicate(last)) return last;
        await delay(50);
    }
    throw new Error(`${label} timed out; last=${JSON.stringify(last)}`);
}
async function freePort(port) {
    const listener = createServer();
    await new Promise((resolve, reject) => {
        listener.once("error", reject);
        listener.listen(port, resolve);
    });
    await new Promise((resolve, reject) => listener.close((error) => (error ? reject(error) : resolve())));
}
const stats = (values) => {
    const sorted = [...values].sort((a, b) => a - b);
    const round = (n) => Math.round(n * 10) / 10;
    return {
        n: sorted.length,
        min: round(sorted[0]),
        median: round(sorted[Math.floor((sorted.length - 1) / 2)]),
        max: round(sorted.at(-1)),
    };
};

// The mock holds each stream after its first chunk until `gate` resolves (at once unless a case sets it).
const providerCalls = [];
let gate = Promise.resolve();
const provider = http.createServer(async (req, res) => {
    let body = "";
    for await (const part of req) body += part;
    providerCalls.push({ at: Date.now() });
    res.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (content) => res.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`);
    chunk("Chat instance reply streaming ");
    await gate;
    if (res.destroyed) return;
    chunk("finished.");
    res.end("data: [DONE]\n\n");
});

let stack;
let browser;
let browserCdp;
const clients = [];
const blocked = [];
const serverLog = [];
const results = [];
const measures = {};
const started = Date.now();
let activeCase = "setup";
let caseStarted = started;
try {
    const serverPort = Number(process.env.SERVER_PORT ?? 6291);
    const vitePort = Number(process.env.VITE_PORT ?? 5391);
    await Promise.all([freePort(serverPort), freePort(vitePort)]);
    await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
    stack = await startStack({
        serverPort,
        vitePort,
        log: (line) => {
            serverLog.push(line);
            if (process.env.DEBUG) process.stderr.write(line);
        },
    });
    browser = await chromium.launch({ executablePath: chromePath, headless: true });
    browserCdp = await browser.newBrowserCDPSession();
    async function client(tab) {
        const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
        blocked.push(await isolateContext(context));
        await context.addInitScript(() => {
            if (window !== window.top || location.origin === "null") return;
            localStorage.removeItem("risu.safeBoot.attempts");
        });
        const page = await context.newPage();
        const c = { tab, context, page, auth: null, epoch: null, errors: [], dialogs: [], console: [] };
        clients.push(c);
        page.on("pageerror", (error) => c.errors.push(String(error)));
        page.on("console", (message) => c.console.push({ at: Date.now(), type: message.type(), text: message.text() }));
        // Every frame's native dialog reaches the page's event, out-of-process sandboxes included.
        page.on("dialog", (dialog) => {
            c.dialogs.push({ at: Date.now(), type: dialog.type(), message: dialog.message() });
            dialog.dismiss().catch(() => {});
        });
        page.on("request", (req) => {
            const headers = req.headers();
            if (headers["risu-auth"]) c.auth = headers["risu-auth"];
            if (headers["x-resource-epoch"]) c.epoch = headers["x-resource-epoch"];
        });
        page.on("response", (res) => {
            if (res.headers()["x-resource-epoch"]) c.epoch = res.headers()["x-resource-epoch"];
        });
        c.api = async (url, body) => {
            const response = await fetch(stack.baseURL + url, {
                method: body === undefined ? "GET" : "POST",
                headers: { "risu-auth": c.auth, "x-resource-epoch": c.epoch, "content-type": "application/json" },
                ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            });
            const data = await response.json().catch(() => null);
            if (data?.epoch) c.epoch = data.epoch;
            return { status: response.status, body: data };
        };
        await openApp(page, stack.baseURL);
        await until("authenticated request", () => c.auth);
        return c;
    }
    const A = await client("Tab A");
    assert.deepEqual(
        await A.page.evaluate(async () => (await import("/src/ts/storage/resourceSync.svelte.ts")).flushResources()),
        { discarded: [], refused: [] },
    );
    async function single(kind) {
        const res = await A.api(`/api/resources/${kind}/main`);
        if (res.status === 404 && ["plugins", "pluginPermissions"].includes(kind))
            return { revision: null, data: kind === "plugins" ? [] : { grants: {}, lastGrantTime: {} } };
        assert.equal(res.status, 200, JSON.stringify(res));
        return res.body;
    }
    const records = Object.fromEntries(
        await Promise.all(
            [
                "ui",
                "presets",
                "modelPresets",
                "modelProfiles",
                "personas",
                "providers",
                "plugins",
                "pluginPermissions",
                "characterOrder",
            ].map(async (kind) => [kind, await single(kind)]),
        ),
    );
    const fixtures = Object.fromEntries(
        ["alpha", "beta", "gamma", "delta", "epsilon", "shown"].map((key) => [
            key,
            { key, name: `Instance ${key}`, chaId: randomUUID(), chatId: randomUUID() },
        ]),
    );
    const refOf = (f) => ({ chaId: f.chaId, chatId: f.chatId });
    const hash = createHash("sha256").update(pluginScript).digest("hex");
    const preset = { ...records.presets.data[0], mainPrompt: "Reply briefly.", maxResponse: 100 };
    const pluginOp = pluginFixtureOp(pluginName, pluginScript, records.plugins);
    pluginOp.data = pluginOp.data.map((plugin) =>
        plugin.name === pluginName ? { ...plugin, chatInstances: true, instanceLocalKeys: [guardKey] } : plugin,
    );
    const seeded = await A.api("/api/resources/batch", {
        ops: [
            ...modelFixtureOps(
                {
                    aiModel: "reverse_proxy",
                    forceReplaceUrl: `http://127.0.0.1:${provider.address().port}/v1/chat/completions`,
                    customProxyRequestModel: "chat-instances-mock",
                    maxContext: 4000,
                    customTokenizer: "tik",
                },
                records.modelPresets,
                records.modelProfiles,
            ),
            {
                kind: "ui",
                id: "main",
                baseRevision: records.ui.revision,
                data: { ...records.ui.data, didFirstSetup: true, useSayNothing: false, language: "en" },
            },
            {
                kind: "presets",
                id: "main",
                baseRevision: records.presets.revision,
                data: [promptFixture(preset), ...records.presets.data.slice(1)],
            },
            {
                kind: "providers",
                id: "main",
                baseRevision: records.providers.revision,
                data: { ...records.providers.data, useStreaming: true, requestRetrys: 0 },
            },
            pluginOp,
            {
                kind: "pluginPermissions",
                id: "main",
                baseRevision: records.pluginPermissions.revision,
                data: {
                    grants: {
                        ...records.pluginPermissions.data.grants,
                        [`${hash}_replacer`]: true,
                        [`${hash}_db`]: true,
                        [`${hash}_dbWrite`]: true,
                    },
                    lastGrantTime: {
                        ...records.pluginPermissions.data.lastGrantTime,
                        [`${pluginName}_replacer_lastGrantTime`]: Date.now(),
                        [`${pluginName}_db_lastGrantTime`]: Date.now(),
                        [`${pluginName}_dbWrite_lastGrantTime`]: Date.now(),
                    },
                },
            },
            ...Object.values(fixtures).map((f) => ({
                kind: "characters",
                id: f.chaId,
                baseRevision: null,
                data: {
                    name: f.name,
                    chaId: f.chaId,
                    type: "character",
                    firstMessage: "Browser chat instance fixture.",
                    desc: "",
                    notes: "",
                    chatFolders: [],
                    emotionImages: [],
                    bias: [],
                    viewScreen: "none",
                    globalLore: [],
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
                },
            })),
            {
                kind: "characterOrder",
                id: "main",
                baseRevision: records.characterOrder.revision,
                data: [...records.characterOrder.data, ...Object.values(fixtures).map((f) => f.chaId)],
            },
        ],
        chats: Object.values(fixtures).map((f) => ({
            characterId: f.chaId,
            chatId: f.chatId,
            baseRevision: null,
            ops: [
                {
                    op: "create",
                    chat: {
                        id: f.chatId,
                        name: "Chat instance chat",
                        note: "",
                        fmIndex: -1,
                        message: [],
                        ...chatBindingFixture(records.modelPresets, records.presets, records.personas),
                    },
                },
            ],
        })),
    });
    assert.equal(seeded.status, 200, JSON.stringify(seeded));
    await openApp(A.page, stack.baseURL);

    // The main instance's sandbox, found by its iframe; a chat instance's by its table row.
    async function frameOf(c, read) {
        const handle = await c.page.evaluateHandle(read, { pluginName });
        const element = handle.asElement();
        if (!element) return null;
        return element.contentFrame();
    }
    const mainFrame = (c) =>
        frameOf(c, async ({ pluginName }) => {
            const v3 = await import("/src/ts/plugins/apiV3/v3.svelte.ts");
            return v3.getV3PluginInstance(pluginName)?.host.iframe ?? null;
        });
    async function chatFrame(c, f) {
        const handle = await c.page.evaluateHandle(
            async ({ pluginName, ref }) => {
                const v3 = await import("/src/ts/plugins/apiV3/v3.svelte.ts");
                return v3.getChatInstance(pluginName, ref)?.iframe ?? null;
            },
            { pluginName, ref: refOf(f) },
        );
        return handle.asElement()?.contentFrame() ?? null;
    }
    const pluginState = (frame) =>
        frame.evaluate(() =>
            globalThis.__chatInstances ? JSON.parse(JSON.stringify(globalThis.__chatInstances)) : null,
        );
    async function mainReady(c) {
        return until(`${c.tab} main instance ready`, async () => {
            const frame = await mainFrame(c);
            const state = frame && (await pluginState(frame).catch(() => null));
            return state?.ready ? { frame, state } : null;
        });
    }
    async function chatInstanceState(c, f) {
        return c.page.evaluate(
            async ({ pluginName, ref }) => {
                const v3 = await import("/src/ts/plugins/apiV3/v3.svelte.ts");
                const instance = v3.getChatInstance(pluginName, ref);
                return instance
                    ? { alive: true, ready: v3.chatInstanceReady(instance), sandbox: instance.iframe.sandbox.value }
                    : { alive: false };
            },
            { pluginName, ref: refOf(f) },
        );
    }
    async function readChat(f) {
        const res = await A.api("/api/resources/read", { chatCollections: [f.chaId] });
        assert.equal(res.status, 200, JSON.stringify(res));
        return res.body.chatCollections[0].chats.find((chat) => chat.id === f.chatId).data;
    }
    const markersIn = (text) =>
        [...String(text).matchAll(/\[chat-instance-marker:([^\]]+)\]/g)].map((match) => match[1]);
    // The chat's only reply and the tokens of the markers on it, once one is there.
    async function marked(f, replies = 1) {
        return until(`${f.name} marker on the server`, async () => {
            const chat = await readChat(f);
            const rows = chat.message.filter((row) => row.role === "char");
            const last = rows.at(-1);
            return rows.length === replies && last && markersIn(last.data).length > 0
                ? { reply: last, tokens: markersIn(last.data), rows }
                : null;
        });
    }
    async function startSend(c, f, key) {
        await c.page.evaluate(
            async ({ ref, key }) => {
                const { sendChat } = await import("/src/ts/process/index.svelte.ts");
                window.__chatInstanceSends ??= {};
                window.__chatInstanceSends[key] = sendChat(-1, {
                    target: ref,
                    input: `Send ${key}.`,
                    localOnly: true,
                }).then(
                    (ok) => ({ ok }),
                    (error) => ({ ok: false, error: String(error) }),
                );
            },
            { ref: refOf(f), key },
        );
    }
    async function sendEnded(c, key) {
        const result = await Promise.race([
            c.page.evaluate((key) => window.__chatInstanceSends[key], key),
            delay(90_000).then(() => ({ ok: false, error: "timed out" })),
        ]);
        assert.deepEqual(result, { ok: true }, `${key} send`);
    }
    async function showing(c) {
        return c.page.evaluate(async () => {
            const { currentChatRef } = await import("/src/ts/storage/chatStore.svelte.ts");
            return currentChatRef();
        });
    }
    // Samples the tab's chat instance table every few milliseconds: first seen, start settled, ready.
    async function watchTimeline(c) {
        await c.page.evaluate(
            async ({ pluginName, refs }) => {
                const v3 = await import("/src/ts/plugins/apiV3/v3.svelte.ts");
                const { currentChatRef } = await import("/src/ts/storage/chatStore.svelte.ts");
                const rows = (window.__chatInstanceTimeline = []);
                const shown = (window.__chatInstanceShown = []);
                const seen = new Map();
                window.__chatInstanceTimer = setInterval(() => {
                    const now = Date.now();
                    const here = currentChatRef();
                    const label = here ? `${here.chaId}/${here.chatId}` : null;
                    if (shown.at(-1)?.label !== label) shown.push({ at: now, label });
                    for (const ref of refs) {
                        const instance = v3.getChatInstance(pluginName, ref);
                        if (!instance) continue;
                        let row = seen.get(instance);
                        if (!row) {
                            row = { chatId: ref.chatId, seen: performance.now(), seenAt: now };
                            seen.set(instance, row);
                            rows.push(row);
                            void instance.start.then((startup) => {
                                row.settled = performance.now();
                                row.startup = startup;
                            });
                        }
                        if (row.ready === undefined && v3.chatInstanceReady(instance)) row.ready = performance.now();
                    }
                }, 1);
            },
            { pluginName, refs: Object.values(fixtures).map(refOf) },
        );
    }
    // Starts the chat's instance the way a job creation asks for it and times its start.
    async function timeEnsure(c, f) {
        return c.page.evaluate(
            async ({ pluginName, ref }) => {
                const v3 = await import("/src/ts/plugins/apiV3/v3.svelte.ts");
                const began = performance.now();
                const ensured = v3.ensureChatInstances(ref);
                const instance = ensured.instances.find((row) => row.main.name === pluginName);
                if (!instance) return { started: false };
                let settled;
                void instance.start.then(() => (settled = performance.now()));
                await ensured.wait;
                const ready = performance.now();
                const startup = await instance.start;
                return {
                    started: true,
                    startup,
                    ready: v3.chatInstanceReady(instance),
                    settleMs: settled - began,
                    readyMs: ready - began,
                };
            },
            { pluginName, ref: refOf(f) },
        );
    }
    async function dispose(c, f) {
        return c.page.evaluate(
            async ({ pluginName, ref }) => {
                const v3 = await import("/src/ts/plugins/apiV3/v3.svelte.ts");
                const instance = v3.getChatInstance(pluginName, ref);
                if (!instance) return false;
                await v3.disposeChatInstance(instance);
                return true;
            },
            { pluginName, ref: refOf(f) },
        );
    }
    async function run(index, fn) {
        activeCase = names[index];
        caseStarted = Date.now();
        await fn();
        assert.deepEqual(
            clients.flatMap((c) => c.errors),
            [],
        );
        const refused = clients
            .flatMap((c) => c.console)
            .filter(
                (row) =>
                    row.text.includes(`[RisuAI Plugin: ${pluginName}]`) &&
                    /did not become ready|Refused/.test(row.text),
            );
        assert.deepEqual(refused, []);
        results.push(activeCase);
        console.log(`PASS ${activeCase} (${((Date.now() - caseStarted) / 1000).toFixed(2)}s)`);
    }

    const mainA = await mainReady(A);
    await watchTimeline(A);

    await run(0, async () => {
        await openCharacterChat(A.page, fixtures.alpha.chaId);
        await until(
            "alpha shown",
            () => showing(A),
            (ref) => ref?.chatId === fixtures.alpha.chatId,
        );
        const first = providerCalls.length;
        let open;
        gate = new Promise((resolve) => (open = resolve));
        await startSend(A, fixtures.alpha, "alpha-1");
        await startSend(A, fixtures.beta, "beta-1");
        // Both requests are in flight before either stream finishes: the two chats generate at once.
        await until("both model requests in flight", () => providerCalls.length - first >= 2);
        open();
        await Promise.all([sendEnded(A, "alpha-1"), sendEnded(A, "beta-1")]);
        const [alpha, beta] = await Promise.all([marked(fixtures.alpha), marked(fixtures.beta)]);
        const alphaFrame = await chatFrame(A, fixtures.alpha);
        const betaFrame = await chatFrame(A, fixtures.beta);
        assert(alphaFrame && betaFrame, "Each generating chat has its chat instance");
        const alphaState = await pluginState(alphaFrame);
        const betaState = await pluginState(betaFrame);
        const mainState = await pluginState(mainA.frame);
        assert.equal(new Set([alphaState.token, betaState.token, mainState.token]).size, 3);
        assert.deepEqual(alpha.tokens, [alphaState.token], "Alpha's marker is its chat instance's");
        assert.deepEqual(beta.tokens, [betaState.token], "Beta's marker is its chat instance's");
        assert.deepEqual(
            alphaState.listened.map((row) => row.chatId),
            [fixtures.alpha.chatId],
        );
        assert.deepEqual(
            betaState.listened.map((row) => row.chatId),
            [fixtures.beta.chatId],
        );
        assert.equal(alphaState.captured.length, 1, JSON.stringify(alphaState));
        assert.equal(betaState.captured.length, 1, JSON.stringify(betaState));
        assert.deepEqual(alphaState.skipped, []);
        assert.deepEqual(betaState.skipped, []);
        // The main instance ran none of these jobs' hooks.
        assert.deepEqual([mainState.captured, mainState.listened, mainState.acted], [[], [], []]);
        for (const f of [fixtures.alpha, fixtures.beta]) {
            const row = await chatInstanceState(A, f);
            assert.equal(row.ready, true);
            assert(!row.sandbox.split(" ").includes("allow-modals"), row.sandbox);
        }
        const timeline = await A.page.evaluate(() => window.__chatInstanceTimeline);
        measures.firstSend = timeline
            .filter((row) => [fixtures.alpha.chatId, fixtures.beta.chatId].includes(row.chatId))
            .map((row) => ({
                chat: row.chatId === fixtures.alpha.chatId ? "alpha" : "beta",
                settleMs: Math.round(row.settled - row.seen),
                readyMs: Math.round(row.ready - row.seen),
                startup: row.startup,
            }));
        assert.equal(measures.firstSend.length, 2, JSON.stringify(timeline));
        assert(measures.firstSend.every((row) => row.readyMs >= row.settleMs && row.startup === "ready"));
        console.log(`MEASURE first-send readiness (4 ms sampling): ${JSON.stringify(measures.firstSend)}`);
        console.log(`MEASURE marker attempts: alpha=${alphaState.acted[0].attempt} beta=${betaState.acted[0].attempt}`);
        measures.alphaToken = alphaState.token;
    });

    let B;
    await run(1, async () => {
        B = await client("Tab B");
        const mainB = await mainReady(B);
        assert.notEqual(mainB.state.token, mainA.state.token);
        // B's main instance wrote its own startup token; the listed key never reached the synced record.
        assert.equal(
            await mainB.frame.evaluate((key) => risuai.pluginStorage.getItem(key), guardKey),
            mainB.state.token,
        );
        for (const c of [A, B]) {
            const owned = await c.page.evaluate(async () => {
                const { settings } = await import("/src/ts/storage/settingsViews.svelte.ts");
                return Object.keys(settings.pluginStorage?._ownedPluginStorage ?? {});
            });
            assert(!owned.some((key) => key.endsWith(guardKey)), JSON.stringify(owned));
        }
        assert.equal(
            await mainA.frame.evaluate((key) => risuai.pluginStorage.getItem(key), guardKey),
            mainA.state.token,
        );
        await startSend(A, fixtures.alpha, "alpha-2");
        await sendEnded(A, "alpha-2");
        const alpha = await marked(fixtures.alpha, 2);
        // The chat's one instance served the next job too.
        assert.deepEqual(alpha.tokens, [measures.alphaToken]);
        const alphaState = await pluginState(await chatFrame(A, fixtures.alpha));
        assert.equal(alphaState.token, measures.alphaToken);
        assert.equal(alphaState.acted.length, 2, JSON.stringify(alphaState));
        assert.deepEqual(alphaState.skipped, []);
        const bState = await pluginState(mainB.frame);
        assert.deepEqual([bState.captured, bState.listened], [[], []]);
    });
    await B.context.close();

    await run(2, async () => {
        await openCharacterChat(A.page, fixtures.shown.chaId);
        const shown = await until(
            "third chat shown",
            () => showing(A),
            (ref) => ref?.chatId === fixtures.shown.chatId,
        );
        const sentAt = Date.now();
        await startSend(A, fixtures.gamma, "gamma-1");
        await sendEnded(A, "gamma-1");
        const gamma = await marked(fixtures.gamma);
        const gammaState = await pluginState(await chatFrame(A, fixtures.gamma));
        assert.deepEqual(gamma.tokens, [gammaState.token]);
        const acted = gammaState.acted[0];
        assert(acted, JSON.stringify(gammaState));
        const label = `${shown.chaId}/${shown.chatId}`;
        // The shown chat in effect when the send began, and every change up to the marker's write.
        const history = (await A.page.evaluate(() => window.__chatInstanceShown)).filter((row) => row.at <= acted.at);
        const from = history.findLastIndex((row) => row.at <= sentAt);
        assert(from >= 0, JSON.stringify(history));
        assert.deepEqual(
            history.slice(from).map((row) => row.label),
            [label],
            "The tab kept showing the third chat until the marker was written",
        );
        assert.equal(
            (await showing(A))?.chatId,
            fixtures.shown.chatId,
            "The tab still shows the third chat after the marker",
        );
        const mainState = await pluginState(mainA.frame);
        assert.deepEqual([mainState.captured, mainState.listened, mainState.acted], [[], [], []]);
        console.log(
            `MEASURE gamma marker attempts=${acted.attempt} listener-to-marker=${acted.at - gammaState.listened[0].at}ms`,
        );
    });

    await run(3, async () => {
        await openCharacterChat(A.page, fixtures.alpha.chaId);
        const consoleFrom = A.console.length;
        const betaToken = (await pluginState(await chatFrame(A, fixtures.beta))).token;
        assert.equal(await dispose(A, fixtures.beta), true);
        assert.deepEqual(await chatInstanceState(A, fixtures.beta), { alive: false });
        // The disposed instance's unload callback ran (its unregistrations reach nothing).
        await until("chat instance unload callback", () =>
            A.console.slice(consoleFrom).some((row) => row.text.includes(`unloaded ${betaToken}`)),
        );
        const registered = await A.page.evaluate(async () => {
            const stores = await import("/src/ts/stores.svelte.ts");
            return {
                settings: stores.additionalSettingsMenu.map((row) => row.id),
                buttons: stores.additionalFloatingActionButtons.map((row) => row.id),
            };
        });
        assert(registered.settings.includes("browser-chat-instances-setting"), JSON.stringify(registered));
        assert(registered.buttons.includes("browser-chat-instances-button"), JSON.stringify(registered));
        const before = await pluginState(mainA.frame);
        await A.page.getByRole("button", { name: buttonName, exact: true }).click();
        await until(
            "button callback in the main instance",
            () => pluginState(mainA.frame),
            (state) => state.buttonClicks === before.buttonClicks + 1,
        );
        await A.page.evaluate(async () => (await import("/src/ts/stores.svelte.ts")).settingsOpen.set(true));
        await A.page.getByRole("button", { name: settingName, exact: true }).click();
        await until(
            "setting callback in the main instance",
            () => pluginState(mainA.frame),
            (state) => state.settingClicks === before.settingClicks + 1,
        );
        await A.page.evaluate(async () => (await import("/src/ts/stores.svelte.ts")).settingsOpen.set(false));
    });

    await run(4, async () => {
        const frame = await chatFrame(A, fixtures.alpha);
        assert(frame, "Alpha's chat instance is alive");
        const sandbox = (await chatInstanceState(A, fixtures.alpha)).sandbox.split(" ");
        assert(!sandbox.includes("allow-modals"), sandbox.join(" "));
        const before = A.dialogs.length;
        const answer = await frame.evaluate(async () => {
            const began = performance.now();
            const confirmed = confirm("Chat instance native confirm");
            const ms = performance.now() - began;
            return {
                confirmed,
                ms,
                alertConfirm: await risuai.alertConfirm("Chat instance alertConfirm"),
                rootDocument: await risuai.getRootDocument(),
            };
        });
        await delay(500);
        assert.equal(answer.confirmed, false);
        assert.equal(answer.alertConfirm, false);
        assert.equal(answer.rootDocument, null);
        assert.deepEqual(A.dialogs.slice(before), [], "No dialog opened anywhere on the page");
        // Control: the main instance's sandbox allows modals, and its confirm() reaches the page's event.
        const mainSandbox = await A.page.evaluate(
            async ({ pluginName }) =>
                (await import("/src/ts/plugins/apiV3/v3.svelte.ts")).getV3PluginInstance(pluginName).host.iframe.sandbox
                    .value,
            { pluginName },
        );
        assert(mainSandbox.split(" ").includes("allow-modals"), mainSandbox);
        assert.equal(await mainA.frame.evaluate(() => confirm("Main instance control confirm")), false);
        await until("control dialog", () => A.dialogs.length === before + 1);
        assert.equal(A.dialogs.at(-1).message, "Main instance control confirm");
        console.log(`MEASURE chat-instance confirm() returned in ${answer.ms.toFixed(2)}ms`);
    });

    // Readiness by direct ensure: the same call a job creation makes, timed on the page clock.
    const samples = [];
    for (let i = 0; i < 6; i++) {
        const sample = await timeEnsure(A, fixtures.epsilon);
        assert(sample.started && sample.ready && sample.startup === "ready", JSON.stringify(sample));
        samples.push(sample);
        assert.equal(await dispose(A, fixtures.epsilon), true);
    }
    measures.ensure = {
        settleMs: stats(samples.map((s) => s.settleMs)),
        readyMs: stats(samples.map((s) => s.readyMs)),
        raw: samples.map((s) => [Math.round(s.settleMs), Math.round(s.readyMs)]),
    };
    console.log(`MEASURE ensure readiness: ${JSON.stringify(measures.ensure)}`);

    // Memory: only tab A's context is open now.
    for (const f of Object.values(fixtures)) await dispose(A, f);
    // Collects garbage in the page and in every out-of-process sandbox, then reads each one's
    // JS heap (frames in one renderer process share its isolate, so equal figures are one heap).
    async function gcEverywhere() {
        const sessions = [await A.context.newCDPSession(A.page)];
        for (const frame of A.page.frames().slice(1)) {
            const session = await A.context.newCDPSession(frame).catch(() => null);
            if (session) sessions.push(session);
        }
        for (const session of sessions) await session.send("HeapProfiler.collectGarbage").catch(() => {});
        const heaps = [];
        for (const session of sessions) {
            const heap = await session.send("Runtime.getHeapUsage").catch(() => null);
            heaps.push(heap ? Math.round(heap.usedSize / 1024) : null);
            await session.detach().catch(() => {});
        }
        return { oopifSessions: sessions.length - 1, heapUsedKiB: heaps };
    }
    // Which renderer process runs the page and each sandbox frame: a user-timing mark per frame,
    // traced through the browser session, gives the pid that recorded it.
    async function framePids() {
        const frames = A.page.frames();
        const marks = frames.map((_, index) => `chat-instances-${index}-${randomUUID()}`);
        await browserCdp.send("Tracing.start", { categories: "blink.user_timing", transferMode: "ReturnAsStream" });
        for (const [index, frame] of frames.entries())
            await frame.evaluate((mark) => performance.mark(mark), marks[index]).catch(() => {});
        const completed = new Promise((resolve) => browserCdp.once("Tracing.tracingComplete", resolve));
        await browserCdp.send("Tracing.end");
        const { stream } = await completed;
        const chunks = [];
        try {
            for (;;) {
                const part = await browserCdp.send("IO.read", { handle: stream });
                chunks.push(Buffer.from(part.data, part.base64Encoded ? "base64" : "utf8"));
                if (part.eof) break;
            }
        } finally {
            await browserCdp.send("IO.close", { handle: stream });
        }
        const events = JSON.parse(Buffer.concat(chunks).toString("utf8")).traceEvents;
        return marks.map((mark) => events.find((event) => event.name === mark)?.pid ?? null);
    }
    async function procMemory(pid) {
        const out = { pid };
        try {
            const status = await readFile(`/proc/${pid}/status`, "utf8");
            for (const name of ["VmRSS", "VmHWM"]) {
                const match = status.match(new RegExp(`^${name}:\\s+(\\d+) kB`, "m"));
                out[name] = match ? Number(match[1]) : null;
            }
        } catch (error) {
            out.error = error.code ?? error.message;
        }
        try {
            const rollup = await readFile(`/proc/${pid}/smaps_rollup`, "utf8");
            const match = rollup.match(/^Pss:\s+(\d+) kB/m);
            out.Pss = match ? Number(match[1]) : null;
        } catch (error) {
            out.Pss = null;
        }
        return out;
    }
    async function memory(label, reset = true) {
        await delay(1500);
        const { oopifSessions, heapUsedKiB } = await gcEverywhere();
        await delay(500);
        const pids = await framePids();
        const { processInfo } = await browserCdp.send("SystemInfo.getProcessInfo");
        const rows = [];
        for (const p of processInfo) {
            const role =
                p.id === pids[0]
                    ? "page"
                    : pids.slice(1).includes(p.id)
                      ? "sandboxes"
                      : p.type === "renderer"
                        ? "other"
                        : "";
            rows.push({ type: p.type, role, ...(await procMemory(p.id)) });
        }
        const { targetInfos } = await browserCdp.send("Target.getTargets");
        const renderers = rows.filter((row) => row.type === "renderer");
        const sum = (list, key) => list.reduce((total, row) => total + (row[key] ?? 0), 0);
        const sandboxRows = rows.filter((row) => row.role === "sandboxes");
        const pageRow = rows.find((row) => row.role === "page");
        const snapshot = {
            label,
            chatInstances: await A.page.evaluate(
                async ({ pluginName, refs }) => {
                    const v3 = await import("/src/ts/plugins/apiV3/v3.svelte.ts");
                    return refs.filter((ref) => v3.getChatInstance(pluginName, ref)).length;
                },
                { pluginName, refs: Object.values(fixtures).map(refOf) },
            ),
            sandboxFrames: A.page.frames().length - 1,
            oopifSessions,
            iframeTargets: targetInfos.filter((t) => t.type === "iframe").length,
            framePids: pids,
            sandboxProcesses: sandboxRows.length,
            pageRssKiB: pageRow?.VmRSS ?? null,
            pagePssKiB: pageRow?.Pss ?? null,
            sandboxRssKiB: sum(sandboxRows, "VmRSS"),
            sandboxPssKiB: sandboxRows.every((row) => row.Pss !== null) ? sum(sandboxRows, "Pss") : null,
            sandboxHwmKiB: sum(sandboxRows, "VmHWM"),
            heapUsedKiB,
            renderers: renderers.length,
            rendererRssKiB: sum(renderers, "VmRSS"),
            rendererHwmKiB: sum(renderers, "VmHWM"),
            rendererPssKiB: renderers.every((row) => row.Pss !== null) ? sum(renderers, "Pss") : null,
            allRssKiB: sum(rows, "VmRSS"),
            allPssKiB: rows.every((row) => row.Pss !== null) ? sum(rows, "Pss") : null,
            processes: rows,
        };
        if (reset) {
            snapshot.resetFailures = [];
            for (const row of rows) {
                await writeFile(`/proc/${row.pid}/clear_refs`, "5").catch((error) =>
                    snapshot.resetFailures.push(`${row.pid}:${error.code}`),
                );
            }
        }
        console.log(`MEASURE memory ${label}: ${JSON.stringify(snapshot)}`);
        return snapshot;
    }
    async function ensureReady(list) {
        const timed = await Promise.all(list.map((f) => timeEnsure(A, f)));
        assert(
            timed.every((t) => t.started && t.ready),
            JSON.stringify(timed),
        );
    }
    measures.memory = [await memory("zero")];
    await ensureReady([fixtures.alpha]);
    measures.memory.push(await memory("one"));
    await ensureReady([fixtures.beta, fixtures.gamma, fixtures.delta]);
    measures.memory.push(await memory("four", false));
    const [zero, one, four] = measures.memory;
    assert.deepEqual([zero.chatInstances, one.chatInstances, four.chatInstances], [0, 1, 4]);
    const mib = (kib) => (kib === null || kib === undefined ? "n/a" : (kib / 1024).toFixed(1));
    const row = (key) => measures.memory.map((s) => mib(s[key])).join(" / ");
    console.log(
        `MEASURE memory summary, zero / one / four chat instances (MiB): ` +
            `all renderers RSS ${row("rendererRssKiB")}, PSS ${row("rendererPssKiB")}; ` +
            `page process RSS ${row("pageRssKiB")}, PSS ${row("pagePssKiB")}; ` +
            `sandbox process RSS ${row("sandboxRssKiB")}, PSS ${row("sandboxPssKiB")}, VmHWM since previous reset ${row("sandboxHwmKiB")}; ` +
            `sandbox JS heap ${measures.memory.map((s) => mib(s.heapUsedKiB[1])).join(" / ")}; ` +
            `renderers ${measures.memory.map((s) => s.renderers).join("/")}, sandbox processes ${measures.memory.map((s) => s.sandboxProcesses).join("/")}, ` +
            `iframe targets ${measures.memory.map((s) => s.iframeTargets).join("/")}`,
    );
    console.log(`MEASURE chrome ${browser.version()}`);
} catch (error) {
    process.exitCode = 1;
    console.error(`FAIL ${activeCase} (${((Date.now() - caseStarted) / 1000).toFixed(2)}s): ${error.stack}`);
    for (const c of clients) {
        if (c.page.isClosed()) continue;
        console.error(c.tab, JSON.stringify({ errors: c.errors, dialogs: c.dialogs }));
        console.error("Console:", JSON.stringify(c.console.filter((row) => row.text.includes("Plugin")).slice(-20)));
        for (const frame of c.page.frames().slice(1)) {
            const state = await frame
                .evaluate(() => globalThis.__chatInstances && JSON.stringify(globalThis.__chatInstances))
                .catch(() => null);
            if (state) console.error("Plugin:", state);
        }
    }
    console.error("Server tail:", serverLog.join("").slice(-4000));
    for (const name of names)
        if (!results.includes(name) && name !== activeCase)
            console.log(`FAIL ${name} (not run after ${activeCase} failure)`);
} finally {
    try {
        if (stack) {
            const denied = await stack.deniedEgress();
            assert.deepEqual(unexpectedEgress(blocked.flat(), denied), []);
            console.log(`PASS egress (${denied.length} expected server attempts denied)`);
        }
    } catch (error) {
        process.exitCode = 1;
        console.error(`FAIL egress: ${error.message}`);
    } finally {
        await browser?.close();
        await stack?.stop();
        provider.closeAllConnections();
        await new Promise((resolve) => provider.close(resolve));
    }
    console.log(
        `${results.length}/${names.length} cases passed (${((Date.now() - started) / 1000).toFixed(2)}s total)`,
    );
}
