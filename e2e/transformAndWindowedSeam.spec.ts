import { createHash, randomUUID } from "node:crypto";
import { startProvider } from "./tests/provider";
import type { WebSocketRoute } from "@playwright/test";
import type { GenerationEvent } from "../shared/jobs.ts";
import type { Chat, Message } from "../shared/database.ts";
import type { PluginPermissionGrants, ResourceReadRequest, ResourceRecord } from "../shared/resources.ts";
import type { MemoryEvent } from "../shared/structuredMemory.ts";
import { memorySourceHashFields, memorySourceHashOf } from "../shared/structuredMemory.ts";
import type { TransformRequest, TransformResponse, TransformTarget } from "../shared/transform.ts";
import { chatBindingFixture, modelFixtureOps } from "../util/playwright/modelProfiles.mjs";
import { openCharacterChat } from "../util/playwright/stack.mjs";
import { expect, settle, test, type BrowserContext, type Page } from "./fixtures";
import { cleanupCharacter, serverChat, serverRecord, session, type BatchBody, type Session } from "./multiClient";

// Desktop checks from manual-checks.md: transform compression/persistence, plugin argument
// invalidation, detached transcript consumers and readAsset's browser HTTP cache. The hour-long
// inlay lease check remains manual. Provisional rendering is ordered with a response gate; the
// manual <100 ms server-wait benchmark deliberately has no wall-clock assertion here.
test.use({ viewport: { width: 1280, height: 900 }, locale: "en-US" });

type Ref = { chaId: string; chatId: string };
type Script = { comment: string; in: string; out: string; type: "editdisplay"; flag: string };
type Fixture = {
    s: Session;
    page: Page;
    ref: Ref;
    memoryPath: string;
    open(): Promise<void>;
    remember(kind: string): Promise<ResourceRecord<unknown>>;
    assets: string[];
};
type Options = {
    messages?: Message[];
    scripts?: Script[];
    chat?: Partial<Chat>;
    withoutWorker?: boolean;
    beforeSeed?(fixture: Fixture): Promise<void>;
};

const ids = (start: number, end: number) => Array.from({ length: end - start }, (_, i) => `m${start + i}`);
const messages = (count: number): Message[] =>
    Array.from({ length: count }, (_, i) => ({
        role: i % 2 ? "char" : "user",
        chatId: `m${i}`,
        data: `Archive row ${i}. TOKEN`,
    }));
const script = (out: string, input = "TOKEN"): Script => ({
    comment: "Browser cache probe",
    in: input,
    out,
    type: "editdisplay",
    flag: "g",
});
const styled = script('<style>.cache-proof { color: rgb(24, 96, 160); }</style><b class="cache-proof">CONFIRMED</b>');
const row = (page: Page, id: string) => page.locator(`.risu-chat[data-chat-id="${id}"]`);
// The greeting placeholder also has data-chat-id, with an empty value.
const rows = (page: Page) => page.locator('.risu-chat[data-chat-id]:not([data-chat-id=""])');

// Keep the harness's document-token init script on a secure origin while stopping the app's save loop.
const park = (page: Page) => page.goto(new URL("/manifest.json", page.url()).href);

async function batch(s: Session, body: BatchBody) {
    const answer = await s.api("/api/resources/batch", { method: "POST", body: JSON.stringify(body) });
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
}

/** Every changed record is captured before writing. Close the context before restoring the shared store. */
async function withChat(
    context: BrowserContext,
    baseURL: string,
    options: Options,
    check: (fixture: Fixture) => Promise<void>,
) {
    const s = await session(context, baseURL);
    const { page } = s;
    const ref = { chaId: randomUUID(), chatId: randomUUID() };
    const originals = new Map<string, ResourceRecord<unknown> | null>();
    const assets: string[] = [];
    let created = false;
    let auth = "";
    context.on("request", (request) => {
        if (request.headers()["risu-auth"]) auth = request.headers()["risu-auth"];
    });
    const remember = async (kind: string) => {
        const result = await s.api<ResourceRecord<unknown>>(`/api/resources/${kind}/main`);
        expect([200, 404]).toContain(result.status);
        if (!originals.has(kind)) originals.set(kind, result.status === 404 ? null : result.body);
        return result.status === 404 ? { kind, id: "main", revision: null, data: {} } : result.body;
    };
    const fixture: Fixture = {
        s,
        page,
        ref,
        assets,
        remember,
        memoryPath: `/api/memory/structured/${ref.chaId}/${ref.chatId}`,
        open: async () => {
            await s.open();
            await openCharacterChat(page, ref.chaId);
            await expect(page.locator("textarea.input-text").first()).toBeVisible();
        },
    };
    try {
        if (options.withoutWorker) {
            // Install after session's egress route: the more specific route must run first.
            await context.route("**/sw.js", (route) =>
                route.fulfill({ status: 503, contentType: "text/javascript", body: "" }),
            );
        }
        await s.open();
        await park(page);
        const [ui, order, models, presets, personas] = await Promise.all([
            serverRecord(s, "ui"),
            serverRecord<string[]>(s, "characterOrder"),
            serverRecord(s, "modelPresets"),
            serverRecord(s, "presets"),
            serverRecord(s, "personas"),
        ]);
        s.setEpoch(ui.epoch);
        originals.set("ui", ui);
        originals.set("characterOrder", order);
        await options.beforeSeed?.(fixture);
        await batch(s, {
            ops: [
                {
                    kind: "ui",
                    id: "main",
                    baseRevision: ui.revision,
                    data: {
                        ...ui.data,
                        didFirstSetup: true,
                        useLegacyGUI: true,
                        language: "en",
                        chatLoadInitialPages: 30,
                        chatLoadAdditionalPages: 15,
                        contextMeter: true,
                        enableDevTools: true,
                        instantRemove: true,
                        askRemoval: false,
                    },
                },
                { kind: "characterOrder", id: "main", baseRevision: order.revision, data: [...order.data, ref.chaId] },
                {
                    kind: "characters",
                    id: ref.chaId,
                    baseRevision: null,
                    data: {
                        chaId: ref.chaId,
                        type: "character",
                        name: `Window archive ${ref.chaId.slice(0, 8)}`,
                        firstMessage: "",
                        customscript: options.scripts ?? [styled],
                    },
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
                                name: "Archive",
                                note: "",
                                localLore: [],
                                ...chatBindingFixture(models, presets, personas),
                                firstMessageDisabled: true,
                                message: options.messages ?? messages(30),
                                ...options.chat,
                            },
                        },
                    ],
                },
            ],
        });
        created = true;
        await check(fixture);
        expect(s.errors).toEqual([]);
    } finally {
        try {
            await context.close();
        } finally {
            try {
                if (created) await cleanupCharacter(s, ref.chaId); // Includes chats and their memory records.
            } finally {
                try {
                    const restores = await Promise.all(
                        Array.from(originals, async ([kind, original]) => {
                            const current = await s.api<ResourceRecord<unknown>>(`/api/resources/${kind}/main`);
                            expect([200, 404]).toContain(current.status);
                            if (current.status === 404 && !original) return [];
                            return [
                                {
                                    kind,
                                    id: "main",
                                    baseRevision: current.status === 404 ? null : current.body.revision,
                                    ...(original ? { data: original.data } : { delete: true as const }),
                                },
                            ];
                        }),
                    );
                    await batch(s, { ops: restores.flat() });
                } finally {
                    if (assets.length) {
                        const response = await fetch(`${baseURL}/api/remove`, {
                            headers: {
                                "risu-auth": auth,
                                "file-path": assets.map((path) => Buffer.from(path).toString("hex")).join("$$"),
                            },
                        });
                        expect(response.status, await response.text()).toBe(200);
                    }
                }
            }
        }
    }
}

type Exchange = { request: TransformRequest; body: TransformResponse; encoding: string; path: string };
/** Correlate continuations with the first call so assertions name message ids, never batch positions. */
function observeTransforms(page: Page, chatId: string) {
    const exchanges: Exchange[] = [];
    const snapshots = new Map<string, TransformRequest>();
    const pending = new Set<Promise<void>>();
    const errors: string[] = [];
    page.on("response", (response) => {
        const path = new URL(response.url()).pathname;
        if (path !== "/api/transform" && path !== "/api/transform/continue") return;
        const work = (async () => {
            const post = response.request().postDataJSON();
            const request: TransformRequest | undefined = path.endsWith("/continue")
                ? snapshots.get(post.snapshotId)
                : post;
            if (request?.context.chatId !== chatId) return;
            expect(response.status()).toBe(200);
            const body: TransformResponse = await response.json();
            if (body.snapshotId) snapshots.set(body.snapshotId, request);
            exchanges.push({ request, body, encoding: response.headers()["content-encoding"] ?? "", path });
        })().catch((error) => {
            errors.push(String(error));
        });
        pending.add(work);
        void work.finally(() => pending.delete(work));
    });
    const answers = (from = 0) =>
        exchanges.slice(from).flatMap(({ request, body, path }) =>
            request.targets.flatMap((target) => {
                if (!target.messageId) return [];
                const result = body.results.find(({ id }) => id === target.id);
                const same = body.same?.find(({ id }) => id === target.id);
                return result || same ? [{ target, result, same, path }] : [];
            }),
        );
    return {
        exchanges,
        answers,
        async wait(expected: string[], from = 0) {
            await expect
                .poll(() => [...new Set(answers(from).map(({ target }) => target.messageId))].sort(), {
                    timeout: 30_000,
                })
                .toEqual([...expected].sort());
            await Promise.all(pending);
            expect(errors).toEqual([]);
        },
    };
}

function expectHits(observed: ReturnType<typeof observeTransforms>, from: number, onlySame = false) {
    const answers = observed.answers(from);
    expect(answers.length).toBeGreaterThan(0);
    for (const { target, result, same } of answers) {
        if (same) expect(same.key, target.messageId).toBe(target.knownKey);
        else {
            expect(onlySame, `Expected compact same for ${target.messageId}`).toBe(false);
            expect(result).toMatchObject({ ok: true, cached: true });
        }
    }
    for (const { body } of observed.exchanges.slice(from)) {
        expect(body.pending ?? []).toEqual([]);
        expect(body.needSource ?? []).toEqual([]);
    }
}

async function home(page: Page) {
    await settle(page);
    await page.evaluate(async () => {
        const { selectCharacter } = await import("/src/ts/storage/selection.svelte.ts");
        selectCharacter(null);
    });
    await expect(rows(page)).toHaveCount(0);
    await expect(page).toHaveURL(/\/$/);
}

async function held(page: Page, ref: Ref) {
    return page.evaluate(async (ref) => {
        const store = await import("/src/ts/storage/chatStore.svelte.ts");
        return { ...store.chatWindow(ref), ids: store.findChat(ref)?.message.map((message) => message.chatId) ?? [] };
    }, ref);
}

async function jump(page: Page, ref: Ref, messageId: string) {
    await page.evaluate(
        async ({ ref, messageId }) => {
            const { requestMessageJump } = await import("/src/ts/messageSearch.svelte.ts");
            requestMessageJump(ref, messageId);
        },
        { ref, messageId },
    );
    await expect(row(page, messageId)).toBeVisible();
    await expect
        .poll(() =>
            page.evaluate(async () => {
                const { pendingMessageJump } = await import("/src/ts/messageSearch.svelte.ts");
                return pendingMessageJump();
            }),
        )
        .toBeNull();
}

async function openMenu(page: Page, name: string) {
    const transcript = page.locator(".default-chat-screen");
    await transcript.locator("div:has(> textarea.input-text) > button:has(> svg.lucide-menu)").click();
    await transcript.getByText(name, { exact: true }).click();
}

// `src/ts/parser/transformClient.ts` supplies the stored result from `src/ts/parser/transformResults.ts`
// so the row can display it while the server confirms it.
test("compressed transforms survive home and reload, painting stored text before confirmation", async ({
    context,
    baseURL,
}) => {
    // Enough real text to exercise compressedJson's 32 KiB threshold, even with staged row mounting.
    const history = messages(30).map((message) => ({
        ...message,
        data:
            message.data +
            " <details><summary>Archive notes</summary>" +
            "The archivist recorded the crossing and the return to the harbor. ".repeat(100) +
            "</details>",
    }));
    await withChat(context, baseURL!, { messages: history }, async ({ page, ref, open }) => {
        const observed = observeTransforms(page, ref.chatId);
        await open();
        await observed.wait(ids(0, 30));
        await expect(rows(page)).toHaveCount(30);
        const compressed = observed.exchanges.filter(
            ({ body }) => Buffer.byteLength(JSON.stringify(body)) >= 32 * 1024,
        );
        expect(compressed.length).toBeGreaterThan(0);
        for (const { encoding } of compressed) expect(encoding).toMatch(/^(zstd|gzip)$/);
        const painted = new Map<string, string>();
        for (const id of ids(0, 30)) {
            await expect(row(page, id).locator("b").filter({ hasText: "CONFIRMED" })).toHaveText("CONFIRMED");
            painted.set(id, await row(page, id).locator(".chattext").innerText());
        }
        // Wait for the real persistence queue, not a fixed sleep before unloading the document.
        await expect
            .poll(() =>
                page.evaluate(async () => {
                    const db = await new Promise<IDBDatabase>((resolve, reject) => {
                        const request = indexedDB.open("risu-transform-results");
                        request.onsuccess = () => resolve(request.result);
                        request.onerror = () => reject(request.error);
                    });
                    try {
                        return await new Promise<number>((resolve, reject) => {
                            const read = db.transaction("entries").objectStore("entries").getAll();
                            read.onsuccess = () =>
                                resolve(read.result.filter((entry) => entry.text.includes("CONFIRMED")).length);
                            read.onerror = () => reject(read.error);
                        });
                    } finally {
                        db.close();
                    }
                }),
            )
            .toBe(30);
        await home(page);
        await page.reload();
        // A document reload can finish before the app has loaded the character list.
        await page.locator("[data-char-id]").first().waitFor({ state: "visible", timeout: 30_000 });
        await expect(page.locator(`[data-char-id="${ref.chaId}"]`).first()).toBeVisible();
        await settle(page);

        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        const heldTargets: TransformTarget[] = [];
        const from = observed.exchanges.length;
        await page.route("**/api/transform", async (route) => {
            const request = route.request().postDataJSON() as TransformRequest;
            if (request.context.chatId !== ref.chatId) return route.fallback();
            const response = await route.fetch();
            expect(response.status()).toBe(200);
            heldTargets.push(...request.targets);
            await gate;
            await route.fulfill({ response });
        });
        try {
            await openCharacterChat(page, ref.chaId);
            await expect
                .poll(() => [...new Set(heldTargets.map((target) => target.messageId))].sort())
                .toEqual(ids(0, 30).sort());
            expect(observed.exchanges).toHaveLength(from);
            for (const [id, text] of painted) {
                await expect(row(page, id).locator(".chattext")).toHaveText(text, { useInnerText: true });
            }
            expect(heldTargets.every((target) => !!target.knownKey)).toBe(true);
            release();
            await observed.wait(ids(0, 30), from);
            expectHits(observed, from);
        } finally {
            release();
            await page.unrouteAll({ behavior: "wait" });
        }
    });
});

test("a v3 display handler reuses unchanged reloads and invalidates after a plugin argument changes", async ({
    context,
    baseURL,
}) => {
    const name = `display-cache-${randomUUID()}`;
    const plugin = {
        name,
        version: "3.0",
        enabled: true,
        customLink: [],
        arguments: { label: "string" },
        realArg: { label: "FIRST" },
        argMeta: { label: { name: "Label" } },
        script: `//@name ${name}\n//@api 3.0\nawait risuai.addRisuScriptHandler('display', async (text) => text + ' Plugin=' + await risuai.getArgument('label'));`,
    };
    await withChat(
        context,
        baseURL!,
        {
            beforeSeed: async ({ s, remember }) => {
                const installed = await remember("plugins");
                const permissions = await remember("pluginPermissions");
                const { grants, lastGrantTime } = permissions.data as Partial<PluginPermissionGrants>;
                // Script handlers need it: a question would cover the chat.
                const grant = `${createHash("sha256").update(plugin.script).digest("hex")}_replacer`;
                await batch(s, {
                    ops: [
                        {
                            kind: "plugins",
                            id: "main",
                            baseRevision: installed.revision,
                            data: [...(installed.data as unknown[]), plugin],
                        },
                        {
                            kind: "pluginPermissions",
                            id: "main",
                            baseRevision: permissions.revision,
                            data: { grants: { ...grants, [grant]: true }, lastGrantTime: { ...lastGrantTime } },
                        },
                    ],
                });
            },
        },
        async ({ s, page, ref, open }) => {
            const observed = observeTransforms(page, ref.chatId);
            await open();
            await observed.wait(ids(0, 30));
            for (const id of ids(0, 30)) await expect(row(page, id)).toContainText("Plugin=FIRST");
            expect(observed.exchanges.some(({ request, body }) => request.handlers && body.pending?.length)).toBe(true);
            await settle(page);
            const unchanged = observed.exchanges.length;
            await page.reload();
            // Boot can paint the eight newest rows while the plugin guest is starting.
            // Those transforms have a different cache key. Verify the full 30-row set with the handler.
            const registered = () =>
                observed.exchanges.findIndex(({ request }, i) => i >= unchanged && !!request.handlers);
            await expect.poll(registered, { timeout: 30_000 }).toBeGreaterThanOrEqual(unchanged);
            const withHandler = registered();
            const previews = observed.exchanges.slice(unchanged, withHandler).flatMap(({ request }) => request.targets);
            expect(previews.length).toBeLessThanOrEqual(8);
            for (const target of previews) expect(ids(22, 30)).toContain(target.messageId);
            await observed.wait(ids(0, 30), withHandler);
            expectHits(observed, withHandler);
            for (const id of ids(0, 30)) await expect(row(page, id)).toContainText("Plugin=FIRST");

            await home(page);
            await park(page);
            const installed = await serverRecord<(typeof plugin)[]>(s, "plugins");
            await batch(s, {
                ops: [
                    {
                        kind: "plugins",
                        id: "main",
                        baseRevision: installed.revision,
                        data: installed.data.map((entry) =>
                            entry.name === name ? { ...entry, realArg: { label: "SECOND" } } : entry,
                        ),
                    },
                ],
            });
            const changed = observed.exchanges.length;
            await open();
            await observed.wait(ids(0, 30), changed);
            // Each message must render afresh first. A later settled-render pass can then
            // confirm that new key, but can never confirm the old argument's output.
            const freshKeys = new Map<string, string>();
            for (const { target, result, same } of observed.answers(changed)) {
                const previous = freshKeys.get(target.messageId!);
                if (same) {
                    expect(previous, `Fresh render before confirming ${target.messageId}`).toBeTruthy();
                    expect(same.key).toBe(previous);
                } else {
                    expect(result).toMatchObject({ ok: true, text: expect.stringContaining("Plugin=SECOND") });
                    if (result?.ok) {
                        if (!previous) expect(result.cached).toBe(false);
                        freshKeys.set(target.messageId!, result.key);
                    }
                }
            }
            expect([...freshKeys.keys()].sort()).toEqual(ids(0, 30).sort());
            expect(observed.exchanges.slice(changed).some(({ body }) => body.pending?.length)).toBe(true);
            for (const id of ids(0, 30)) await expect(row(page, id)).toContainText("Plugin=SECOND");
        },
    );
});

test("Timeline keeps unloaded retracted citations and Remove subsequent deletes the whole suffix after a jump", async ({
    context,
    baseURL,
}) => {
    const history = messages(100);
    await withChat(
        context,
        baseURL!,
        { messages: history, chat: { memoryEnabled: true, memoryMode: "structuredMemory" } },
        async ({ s, page, ref, memoryPath, open }) => {
            const event: Omit<MemoryEvent, "createdRevision"> = {
                id: randomUUID(),
                title: "Retracted crossing at m10",
                summary: "The crossing was retracted.",
                participants: [],
                storyTime: { text: "" },
                keyLines: [],
                stateChanges: [],
                knowledge: [],
                relationshipShifts: [],
                openThreads: { add: [], close: [], transitions: [] },
                writerRun: randomUUID(),
                status: "retracted",
                sources: [
                    {
                        messageId: "m10",
                        index: 10,
                        hash: memorySourceHashOf(
                            createHash("sha256").update(memorySourceHashFields(history[10], 3)).digest("hex"),
                            3,
                        ),
                    },
                ],
            };
            const restored = await s.api(`${memoryPath}/restore`, {
                method: "POST",
                body: JSON.stringify({ pages: [], threads: [], events: [event] }),
            });
            expect(restored.status, JSON.stringify(restored.body)).toBe(200);
            await open();
            await expect(rows(page)).toHaveCount(30);
            expect(await held(page, ref)).toMatchObject({ startIndex: 70, totalMessages: 100, ids: ids(70, 100) });
            // Positive tail control makes the historical absence below meaningful.
            await expect(row(page, "m99").locator(".button-icon-reroll").first()).toBeAttached();
            const panel = page.getByRole("dialog", { name: "Structured Memory", exact: true });
            // The panel now hydrates the full transcript. Hold that real response to cover the
            // unloaded m10 case as well as the reconciled view after hydration completes.
            let release!: () => void;
            const gate = new Promise<void>((resolve) => {
                release = resolve;
            });
            let loadingFullChat = false;
            await page.route("**/api/resources/read", async (route) => {
                const request = route.request().postDataJSON() as ResourceReadRequest;
                if (!request.chats?.some((entry) => entry.characterId === ref.chaId && entry.id === ref.chatId)) {
                    return route.fallback();
                }
                const response = await route.fetch();
                expect(response.status()).toBe(200);
                loadingFullChat = true;
                await gate;
                await route.fulfill({ response });
            });
            try {
                await openMenu(page, "Structured Memory");
                await expect.poll(() => loadingFullChat).toBe(true);
                // `src/lib/Others/StructuredMemory/TimelineTab.svelte` must keep cleanup gated during the read.
                await panel.getByRole("button", { name: /^Timeline/ }).click();
                await panel.getByRole("button", { name: "Manage", exact: true }).click();
                await expect(panel.getByText(event.title, { exact: true })).toBeVisible();
                await expect(panel.locator("[data-memory-retracted-events]")).toContainText("1");
                expect((await held(page, ref)).ids).toEqual(ids(70, 100));
                await expect(panel.locator("[data-memory-remove-orphans]")).toHaveCount(0);
                release();
                await expect.poll(async () => (await held(page, ref)).ids).toEqual(ids(0, 100));
                await expect(panel.locator("[data-memory-remove-orphans]")).toHaveCount(0);
            } finally {
                release();
                await page.unrouteAll({ behavior: "wait" });
            }
            // Full residency does not expand the mounted transcript.
            await expect(row(page, "m10")).toHaveCount(0);
            await panel.locator("[data-memory-panel-close]").click();
            // Reload restores the tail window before testing a genuinely detached jump.
            await page.reload();
            await expect.poll(async () => (await held(page, ref)).ids).toEqual(ids(70, 100));
            await jump(page, ref, "m20");
            expect(await held(page, ref)).toMatchObject({ hasNewer: true, totalMessages: 100 });
            await expect(page.locator(".risu-chat .button-icon-reroll")).toHaveCount(0);
            await row(page, "m20").hover();
            await row(page, "m20").locator(".button-icon-remove").click();
            await page.getByText("Remove this message and all following messages", { exact: true }).click();
            await settle(page);
            expect((await serverChat(s, ref.chaId, ref.chatId)).data.message.map((message) => message.chatId)).toEqual(
                ids(0, 20),
            );
            await expect.poll(async () => (await held(page, ref)).ids).toEqual(ids(0, 20));
            await expect(rows(page)).toHaveCount(20);
            for (const id of ids(20, 100)) await expect(row(page, id)).toHaveCount(0);
            await expect(row(page, "m19")).toBeAttached();
        },
    );
});

for (const viewportDependent of [false, true]) {
    test(`prepend preserves existing rows and resize ${viewportDependent ? "rerenders viewport readers" : "confirms viewport-independent scripts"}`, async ({
        context,
        baseURL,
    }) => {
        await withChat(
            context,
            baseURL!,
            {
                messages: messages(130),
                scripts: viewportDependent ? [script("CONFIRMED size={{screenwidth}}x{{screenheight}}")] : [styled],
            },
            async ({ page, ref, open }) => {
                const initialIds = ids(100, 130);
                const prependedIds = ids(85, 100);
                const observed = observeTransforms(page, ref.chatId);
                await open();
                await observed.wait(initialIds);
                await expect(rows(page)).toHaveCount(30);
                if (!viewportDependent)
                    await expect(row(page, "m129").locator("b").filter({ hasText: "CONFIRMED" })).toHaveCSS(
                        "color",
                        "rgb(24, 96, 160)",
                    );
                else await expect(row(page, "m129")).toContainText("size=1280x900");
                const before = observed.exchanges.length;
                const oldNodes = await rows(page).elementHandles();
                // One reversed scroll fetches 75 older rows, but mounts only the next 15.
                await page.locator(".default-chat-screen").evaluate((element) => {
                    element.scrollTop = -element.scrollHeight;
                });
                await expect(rows(page)).toHaveCount(45);
                await expect
                    .poll(() => held(page, ref))
                    .toMatchObject({
                        startIndex: 25,
                        hasOlder: true,
                        ids: ids(25, 130),
                    });
                await expect
                    .poll(() =>
                        prependedIds.every((id) =>
                            observed.answers(before).some(({ target }) => target.messageId === id),
                        ),
                    )
                    .toBe(true);
                for (const id of prependedIds) await expect(row(page, id)).toContainText("CONFIRMED");
                await settle(page);
                for (const node of oldNodes) {
                    expect(await node.evaluate((element) => element.isConnected)).toBe(true);
                    await node.dispose();
                }
                for (const { target, result, same } of observed.answers(before)) {
                    if (!initialIds.includes(target.messageId!)) continue;
                    expect(
                        !!same || (result?.ok && result.cached),
                        `No coordinate-only miss for ${target.messageId}`,
                    ).toBe(true);
                }
                // Prepend itself must never ask the old rows to run again, including a digest-only miss.
                for (const { request, body } of observed.exchanges.slice(before)) {
                    const previous = request.targets.filter((target) => initialIds.includes(target.messageId!));
                    for (const target of previous) {
                        expect(body.needSource ?? []).not.toContainEqual({ id: target.id });
                        expect(body.pending ?? []).not.toContainEqual(expect.objectContaining({ id: target.id }));
                    }
                }
                await home(page);
                await page.setViewportSize({ width: 1100, height: 760 });
                const resized = observed.exchanges.length;
                await openCharacterChat(page, ref.chaId);
                await observed.wait(initialIds, resized);
                if (viewportDependent) {
                    for (const { result, same } of observed.answers(resized)) {
                        expect(same).toBeUndefined();
                        expect(result).toMatchObject({
                            ok: true,
                            cached: false,
                            text: expect.stringContaining("size=1100x760"),
                        });
                    }
                    for (const id of initialIds) await expect(row(page, id)).toContainText("size=1100x760");
                } else expectHits(observed, resized, true);
            },
        );
    });
}

test.describe("workerless HTTP cache", () => {
    test.use({ serviceWorkers: "block" });

    // The mounted image goes through getFileSrc in `src/ts/globalApi.svelte.ts` on both visits.
    test("readAsset without a service worker revalidates content-named chat images with HTTP 304", async ({
        context,
        baseURL,
        browserName,
    }) => {
        test.skip(browserName !== "chromium", "Raw HTTP 304 status is observed through Chromium CDP.");
        // Same uncontrolled-page setup as storedFileSrc.spec.ts. Routes are removed before measuring:
        // Playwright routing disables the HTTP cache, which would invalidate this test's premise.
        await withChat(
            context,
            baseURL!,
            { messages: messages(1), scripts: [], withoutWorker: true },
            async ({ s, page, ref, assets, open }) => {
                await s.open();
                expect(await page.evaluate(() => navigator.serviceWorker.controller)).toBeNull();
                const { path, digest } = await page.evaluate(async (nonce) => {
                    const canvas = document.createElement("canvas");
                    canvas.width = 32;
                    canvas.height = 24;
                    const drawing = canvas.getContext("2d")!;
                    drawing.fillStyle = "#1860a0";
                    drawing.fillRect(0, 0, 32, 24);
                    drawing.fillStyle = "#ffffff";
                    drawing.fillText(nonce, 0, 16);
                    const blob = await new Promise<Blob>((resolve) =>
                        canvas.toBlob((blob) => resolve(blob!), "image/png"),
                    );
                    // A unique suffix gives this case its own content hash, even if canvas fonts differ.
                    const png = new Uint8Array(await blob.arrayBuffer());
                    const suffix = new TextEncoder().encode(nonce);
                    const bytes = new Uint8Array(png.length + suffix.length);
                    bytes.set(png);
                    bytes.set(suffix, png.length);
                    const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (b) =>
                        b.toString(16).padStart(2, "0"),
                    ).join("");
                    const { saveAsset } = await import("/src/ts/globalApi.svelte.ts");
                    return { path: await saveAsset(bytes), digest: hash };
                }, randomUUID());
                assets.push(path);
                expect(path).toBe(`assets/${digest}.png`);
                await park(page);
                const chat = await serverChat(s, ref.chaId, ref.chatId);
                const character = await serverRecord(s, "characters", ref.chaId);
                await batch(s, {
                    ops: [
                        {
                            kind: "characters",
                            id: ref.chaId,
                            baseRevision: character.revision,
                            data: { ...character.data, additionalAssets: [["picture", path, "png"]] },
                        },
                    ],
                    chats: [
                        {
                            characterId: ref.chaId,
                            chatId: ref.chatId,
                            baseRevision: chat.revision,
                            ops: [
                                {
                                    op: "replace",
                                    chat: {
                                        ...chat.data,
                                        message: [{ role: "char", chatId: "m0", data: "{{img::picture}}" }],
                                    },
                                },
                            ],
                        },
                    ],
                });
                const cdp = await context.newCDPSession(page);
                await cdp.send("Network.enable");
                await cdp.send("Network.setBlockedURLs", {
                    urls: ["*://fonts.googleapis.com/*", "*://fonts.gstatic.com/*"],
                });
                await context.unrouteAll({ behavior: "wait" });
                await cdp.send("Network.setCacheDisabled", { cacheDisabled: false });
                const url = new URL(`/api/asset/${Buffer.from(path).toString("hex")}`, baseURL).href;
                const requests = new Map<string, { method: string; headers: Record<string, unknown> }>();
                const wire: { requestId: string; status: number; headers: Record<string, unknown> }[] = [];
                cdp.on("Network.requestWillBeSent", ({ requestId, request }) => {
                    if (request.url === url)
                        requests.set(requestId, { method: request.method, headers: request.headers });
                });
                cdp.on("Network.responseReceivedExtraInfo", ({ requestId, statusCode, headers }) => {
                    wire.push({ requestId, status: statusCode, headers });
                });
                const assetWire = () => wire.filter(({ requestId }) => requests.has(requestId));
                const image = row(page, "m0").locator(".chattext img");
                const assertImage = async () => {
                    await expect(image).toHaveAttribute("src", /^blob:/);
                    await expect
                        .poll(() =>
                            image.evaluate((node) => ({
                                complete: (node as HTMLImageElement).complete,
                                width: (node as HTMLImageElement).naturalWidth,
                                height: (node as HTMLImageElement).naturalHeight,
                            })),
                        )
                        .toEqual({ complete: true, width: 32, height: 24 });
                    expect(await page.evaluate(() => navigator.serviceWorker.controller)).toBeNull();
                };
                await open();
                await assertImage();
                await expect.poll(() => assetWire().map(({ status }) => status)).toEqual([200]);
                expect([...requests.values()].map(({ method }) => method)).toEqual(["GET"]);
                const firstBytes = await image.evaluate(async (node) =>
                    Array.from(new Uint8Array(await (await fetch((node as HTMLImageElement).src)).arrayBuffer())),
                );
                expect(createHash("sha256").update(Buffer.from(firstBytes)).digest("hex")).toBe(digest);
                await settle(page);
                await page.reload();
                await assertImage();
                await expect.poll(() => assetWire().map(({ status }) => status)).toEqual([200, 304]);
                expect([...requests.values()].map(({ method }) => method)).toEqual(["GET", "GET"]);
                expect(
                    await image.evaluate(async (node) =>
                        Array.from(new Uint8Array(await (await fetch((node as HTMLImageElement).src)).arrayBuffer())),
                    ),
                ).toEqual(firstBytes);
                await cdp.detach();
            },
        );
    });
});

test("an older detached window keeps whole-chat CBS values and labels unloaded OOC, context and DevTool data", async ({
    context,
    baseURL,
}) => {
    const history = messages(160);
    history[159].data = "Whole-chat tail sentinel";
    await withChat(
        context,
        baseURL!,
        {
            messages: history,
            scripts: [script("last={{lastmessageid}} index={{chatindex}} previous={{previouschatlog::159}}")],
            chat: {
                oocSegment: { id: "segment-tail", anchorMessageId: "m159" },
                oocLog: {
                    exchange: {
                        id: "exchange",
                        segment: "segment-tail",
                        anchorMessageId: "m159",
                        question: "What happened at the harbor?",
                        answer: "The archive is complete.",
                        time: 1,
                    },
                },
            },
        },
        async ({ page, ref, open }) => {
            await open();
            await expect(row(page, "m159")).toContainText("Whole-chat tail sentinel");
            await jump(page, ref, "m20");
            const window = await held(page, ref);
            expect(window).toMatchObject({ totalMessages: 160, hasOlder: true, hasNewer: true });
            expect(window.ids.length).toBeLessThanOrEqual(30);
            expect(window.ids).not.toContain("m159");
            expect(window.startIndex).toBeGreaterThan(0);
            await expect(row(page, "m20")).toContainText("last=159 index=20 previous=Whole-chat tail sentinel");
            // `src/lib/ChatScreens/ContextMeter.svelte` and `src/lib/Others/OocPanel.svelte` must both
            // recognize the incomplete window.
            await expect(page.getByText("Context report not loaded", { exact: true })).toBeVisible();
            await openMenu(page, "OOC session");
            const panel = page.getByRole("dialog", { name: "OOC session", exact: true });
            await expect(
                panel.getByText(
                    "This segment's anchor is not in the loaded messages. The new-message count is unknown.",
                    { exact: true },
                ),
            ).toBeVisible();
            await expect(
                panel.getByText("This segment's anchor message is gone. Refresh the OOC session to continue.", {
                    exact: true,
                }),
            ).toHaveCount(0);
            await panel.getByRole("button", { name: "Close OOC session" }).click();
            // Check the loaded-message count in `src/lib/SideBars/DevTool.svelte`.
            await page.locator("button:has(> svg.lucide-wrench)").click();
            await page.getByRole("button", { name: "Tokens", exact: true }).click();
            await expect(page.getByText("Loaded Messages", { exact: true })).toBeVisible();
            // Clicking a composer menu may page nearby rows as it scrolls into view, but these
            // consumers must still describe a partial transcript with the tail unloaded.
            const after = await held(page, ref);
            expect(after.hasNewer).toBe(true);
            expect(after.ids).not.toContain("m159");
            expect(after.ids.length).toBeLessThan(160);
        },
    );
});

test("a detached Send, job socket resync and warm chat return transfer only bounded windows", async ({
    context,
    baseURL,
}) => {
    let releaseProvider!: () => void;
    const gate = new Promise<void>((resolve) => {
        releaseProvider = resolve;
    });
    const providerErrors: string[] = [];
    const provider = await startProvider(async (request, response) => {
        try {
            const parts: Buffer[] = [];
            for await (const chunk of request) parts.push(chunk as Buffer);
            const body = JSON.parse(Buffer.concat(parts).toString());
            if (!body.stream) {
                response.writeHead(200, { "content-type": "application/json" });
                response.end(
                    JSON.stringify({
                        choices: [{ message: { role: "assistant", content: "Window reply complete." } }],
                    }),
                );
                return;
            }
            response.writeHead(200, { "content-type": "text/event-stream" });
            const write = (content: string) =>
                response.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`);
            write("Window reply");
            await gate;
            if (response.destroyed) return;
            write(" complete.");
            response.end("data: [DONE]\n\n");
        } catch (error) {
            providerErrors.push(String(error));
            response.destroy();
        }
    });
    const url = `${provider.origin}/v1/chat/completions`;
    try {
        await withChat(
            context,
            baseURL!,
            {
                messages: messages(150),
                scripts: [],
                beforeSeed: async ({ s, remember }) => {
                    const models = await remember("modelPresets");
                    const profiles = await remember("modelProfiles");
                    const providers = await remember("providers");
                    await batch(s, {
                        ops: [
                            ...modelFixtureOps(
                                {
                                    aiModel: "reverse_proxy",
                                    forceReplaceUrl: url,
                                    customProxyRequestModel: "mock",
                                    customTokenizer: "tik",
                                },
                                models,
                                profiles,
                            ),
                            {
                                kind: "providers",
                                id: "main",
                                baseRevision: providers.revision,
                                data: { ...(providers.data as object), useStreaming: true },
                            },
                        ],
                    });
                },
            },
            async ({ s, page, ref, open }) => {
                const secondId = randomUUID();
                const original = await serverChat(s, ref.chaId, ref.chatId);
                await batch(s, {
                    chats: [
                        {
                            characterId: ref.chaId,
                            chatId: secondId,
                            baseRevision: null,
                            ops: [
                                {
                                    op: "create",
                                    chat: {
                                        ...original.data!,
                                        id: secondId,
                                        name: "Other chat",
                                        message: [{ role: "char", chatId: "other-row", data: "Other chat is open." }],
                                    },
                                },
                            ],
                        },
                    ],
                });
                const reads: ResourceReadRequest[] = [];
                const frames: GenerationEvent[] = [];
                const attaches: URL[] = [];
                let jobSocket: WebSocketRoute | undefined;
                page.on("request", (request) => {
                    if (new URL(request.url()).pathname === "/api/resources/read") reads.push(request.postDataJSON());
                });
                // Relay unmodified traffic to the real server. The explicit protocol resync below is
                // answered by the real job and installed by the tab's normal event dispatcher.
                await page.routeWebSocket(/\/api\/generations\/[^/]+\/ws(?:\?|$)/, (socket) => {
                    attaches.push(new URL(socket.url()));
                    const server = socket.connectToServer();
                    jobSocket = server;
                    server.onMessage((message) => {
                        frames.push(JSON.parse(String(message)));
                        socket.send(message);
                    });
                });
                const expectBoundedTraffic = () => {
                    expect(
                        reads.filter((read) =>
                            read.chats?.some((chat) => chat.characterId === ref.chaId && chat.id === ref.chatId),
                        ),
                    ).toEqual([]);
                    expect(
                        frames.filter(
                            (event) =>
                                event.type === "resource" &&
                                event.kind === "chats" &&
                                event.characterId === ref.chaId &&
                                event.id === ref.chatId,
                        ),
                    ).toEqual([]);
                };
                try {
                    await open();
                    await expect(row(page, "m149")).toContainText("Archive row 149");
                    const composer = page.locator("textarea.input-text").first();
                    await composer.fill("Continue the windowed archive.");
                    await jump(page, ref, "m20");
                    expect(await held(page, ref)).toMatchObject({ totalMessages: 150, hasNewer: true });
                    expect((await held(page, ref)).ids).not.toContain("m149");
                    // Send without Playwright scrolling the composer into view and paging newer
                    // neighbors before the detached-tail admission can take its snapshot.
                    await page.locator("button.button-icon-send").first().dispatchEvent("click");
                    await expect(
                        page.locator(".risu-chat .chattext").filter({ hasText: "Window reply" }),
                    ).toBeVisible();
                    expectBoundedTraffic();
                    expect(attaches.length).toBeGreaterThan(0);
                    expect(attaches.every((attach) => attach.searchParams.get("chatView") === "tail")).toBe(true);
                    const view = await held(page, ref);
                    expect(view.hasNewer).toBe(false);
                    const from = frames.length;
                    expect(jobSocket).toBeDefined();
                    jobSocket!.send(
                        JSON.stringify({
                            type: "resync",
                            chatView: "tail",
                            tailFromMessageId: view.ids[0],
                            omitMeta: view.omittedMeta,
                        }),
                    );
                    await expect
                        .poll(() =>
                            frames.slice(from).some((event) => event.type === "chatWindow" && event.id === ref.chatId),
                        )
                        .toBe(true);
                    const window = frames
                        .slice(from)
                        .find((event) => event.type === "chatWindow" && event.id === ref.chatId)!;
                    expect(window).toMatchObject({
                        type: "chatWindow",
                        totalMessages: 152,
                        hasOlder: true,
                        hasNewer: false,
                    });
                    if (window.type === "chatWindow") expect(window.data.message.length).toBeLessThan(152);
                    releaseProvider();
                    await expect(
                        page.locator(".risu-chat .chattext").filter({ hasText: "Window reply complete." }),
                    ).toBeVisible();
                    await expect(page.locator('button[aria-labelledby="cancel"]')).toHaveCount(0);
                    await expect.poll(() => frames.some((event) => event.type === "done")).toBe(true);
                    await settle(page);
                    const completed = await held(page, ref);
                    expect(completed).toMatchObject({ totalMessages: 152, hasOlder: true, hasNewer: false });
                    await page.evaluate(
                        async (id) => (await import("/src/ts/globalApi.svelte.ts")).changeChatTo(id),
                        secondId,
                    );
                    await expect(row(page, "other-row")).toContainText("Other chat is open.");
                    await page.evaluate(
                        async (id) => (await import("/src/ts/globalApi.svelte.ts")).changeChatTo(id),
                        ref.chatId,
                    );
                    await expect(
                        page.locator(".risu-chat .chattext").filter({ hasText: "Window reply complete." }),
                    ).toBeVisible();
                    await settle(page);
                    expect(await held(page, ref)).toMatchObject({
                        totalMessages: 152,
                        hasOlder: true,
                        hasNewer: false,
                    });
                    expectBoundedTraffic();
                    expect(providerErrors).toEqual([]);
                } finally {
                    releaseProvider();
                    // Cleanup waits on the real job, including when an assertion interrupted the send.
                    await expect
                        .poll(
                            async () =>
                                (await s.api(`/api/generations/current?characterId=${ref.chaId}&chatId=${ref.chatId}`))
                                    .body,
                        )
                        .toBeNull();
                }
            },
        );
    } finally {
        releaseProvider();
        await provider.close("force");
    }
});
