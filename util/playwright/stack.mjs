// Starts an isolated app stack for browser checks: the self-host server in a fresh temporary
// working directory (so it gets an empty `save/`, see `server/src/main.ts` `rootDir`; `public/` and
// `server/assets/` are linked in and `version.json` is copied in) and the Vite
// dev server proxying to it. Used by `playwright.config.ts` and the `util/playwright/` scripts.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { isIPv4 } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const chromePath = process.env.RISU_CHROME ?? "/usr/bin/google-chrome";

/** Install a v3 plugin at boot using the persisted shape written by importPlugin. */
export function pluginFixtureOp(name, script, plugins) {
    return {
        kind: "plugins",
        id: "main",
        baseRevision: plugins.revision,
        data: [
            ...plugins.data.filter((plugin) => plugin.name !== name),
            { name, script, version: "3.0", enabled: true, arguments: {}, realArg: {}, customLink: [], argMeta: {} },
        ],
    };
}

/** Hosts a check may reach: the app, its server, and the checks' local mocks. */
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]", "0.0.0.0", "host.docker.internal"]);

/**
 * The server's egress guard for the dev stack (an `--import` preload, the harness only): `fetch` to
 * a non-local host is refused and the URL appended to `denied`. It is a tripwire, not a boundary: it
 * sees `fetch` (every provider, hub, and auxiliary call of the server) but not a redirect a local
 * answer gives, nor Node `http`/`https` requests (the local-network streaming route, Lua's `request`).
 * The boundary is `offline.sh` (no network but loopback); the checks count the attempts the guard
 * and `isolateContext` intercepted.
 */
function egressGuard(denied) {
    return `const local = new Set(${JSON.stringify([...LOCAL_HOSTS])});
const realFetch = globalThis.fetch;
const { appendFileSync } = await import("node:fs");
globalThis.fetch = async (input, init) => {
    const href = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(href);
    if (url.protocol === "data:" || url.protocol === "blob:" || local.has(url.hostname)) return realFetch(input, init);
    try { appendFileSync(${JSON.stringify(denied)}, url.href + "\\n"); } catch {}
    throw new TypeError("egress denied by the check harness: " + url.origin);
};
`;
}

/** Refused on purpose, not a failure: the CDN stylesheets the page loads, the home screen's hub listing. */
const EXPECTED_BLOCKED = new Set(["cdn.jsdelivr.net", "fonts.googleapis.com", "fonts.gstatic.com"]);
const EXPECTED_DENIED = new Set(["sv.risuai.xyz"]);

/** The refused requests that were not expected (`isolateContext`'s list and the server's `deniedEgress()`). */
export function unexpectedEgress(blocked, denied = []) {
    return [
        ...blocked.filter((href) => !EXPECTED_BLOCKED.has(new URL(href).hostname)),
        ...denied.filter((href) => !EXPECTED_DENIED.has(new URL(href).hostname)),
    ];
}

/**
 * Keeps a browser context's HTTP requests on local hosts (the app and the checks' mocks): any other
 * is aborted and recorded in the returned list (fonts and CDN stylesheets are expected there).
 * WebSockets are not routed (the app opens its own only), and the app's own service worker is not
 * blocked: the built app needs it at boot (`/sw/init`) and reloads without it.
 */
export async function isolateContext(context) {
    const blocked = [];
    await context.route("**/*", (route) => {
        const url = new URL(route.request().url());
        if (url.protocol === "data:" || url.protocol === "blob:" || LOCAL_HOSTS.has(url.hostname)) {
            return route.continue();
        }
        blocked.push(url.href);
        return route.abort();
    });
    return blocked;
}

async function waitForHttp(url, child, timeoutMs, isListening) {
    const assertRunning = () => {
        const status = child.exitCode ?? child.signalCode;
        if (status !== null) throw new Error(`${url}: process exited with ${status}`);
    };
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        assertRunning();
        if (!isListening || isListening()) {
            const res = await fetch(url, { signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())) }).catch(
                () => null,
            );
            if (res?.ok) {
                // Without a bind signal another listener could answer while this child dies on EADDRINUSE.
                if (!isListening) await new Promise((resolve) => setTimeout(resolve, 500));
                assertRunning();
                return;
            }
        }
        await new Promise((resolve) => setTimeout(resolve, 250));
    }
    throw new Error(`${url} did not answer within ${timeoutMs} ms`);
}

async function run(command, args, options, log) {
    const child = spawn(command, args, { ...options, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", (chunk) => log?.(chunk.toString()));
    child.stderr.on("data", (chunk) => log?.(chunk.toString()));
    // A failed spawn emits error, then close without exit. Only hand live children to stop().
    await once(child, "spawn");
    return child;
}

function stop(child, signal = "SIGTERM") {
    if (!child || child.exitCode !== null || child.signalCode !== null) {
        return Promise.resolve();
    }
    return new Promise((resolve) => {
        const timer = setTimeout(() => child.kill("SIGKILL"), 10_000);
        child.once("exit", () => {
            clearTimeout(timer);
            resolve();
        });
        child.kill(signal);
    });
}

async function prepareServerDirectory(workDir) {
    // Link `public/` for the script workers' `public/lua/json.lua` and `server/assets/` for tokenizer
    // payloads; copy the app version. `rm` removes the links without touching the repository files.
    await symlink(path.join(repoRoot, "public"), path.join(workDir, "public"), "dir");
    await mkdir(path.join(workDir, "server"));
    await symlink(path.join(repoRoot, "server/assets"), path.join(workDir, "server/assets"), "dir");
    await copyFile(path.join(repoRoot, "version.json"), path.join(workDir, "version.json"));
}

const SERVER_OVERRIDES = new Set([
    "PORT",
    "RISU_HOST",
    "RISU_SAVE_DIR",
    "RISU_DIAGNOSTICS_DIR",
    "RISU_DIAGNOSTICS_MAX_BYTES",
    "RISU_AGENT_DEV_AUTH_BYPASS",
    "RISU_AGENT_DEV_ASSET_CLOCK_OFFSET_MS",
    "RISU_PASSWORD_SHA256",
    "NODE_OPTIONS",
]);

/** Filter inherited names before applying fixture settings. Windows child processes ignore key casing. */
export function serverEnvironment() {
    const env = { ...process.env };
    for (const key of Object.keys(env)) {
        if (SERVER_OVERRIDES.has(key.toUpperCase())) delete env[key];
    }
    return env;
}

/** Serve a production build on loopback. Resolve RISU_DIST before linking it into a fresh working directory. */
export async function startMeasurementServer(defaultPort) {
    const port = Number(process.env.PORT ?? defaultPort);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid PORT");
    const baseURL = `http://127.0.0.1:${port}`;
    const dist = path.resolve(process.env.RISU_DIST ?? path.join(repoRoot, "dist"));
    if (!existsSync(path.join(dist, "index.html"))) throw new Error("No production build: run `pnpm build` first.");
    const workDir = await mkdtemp(path.join(os.tmpdir(), "risu-measure-"));
    const savePath = path.join(workDir, "measure-save");
    let server;
    const cleanup = async () => {
        await stop(server);
        await rm(workDir, { recursive: true, force: true, maxRetries: 5 });
    };
    try {
        await prepareServerDirectory(workDir);
        await symlink(dist, path.join(workDir, "dist"), "dir");
        // main.ts prints the URL and non-default store from this child's listen callback.
        // Do not send even the readiness request to a listener that already owns the port.
        let listening = false;
        let output = "";
        server = await run(
            process.execPath,
            [path.join(repoRoot, "server/src/main.ts")],
            {
                cwd: workDir,
                env: {
                    ...serverEnvironment(),
                    PORT: String(port),
                    RISU_HOST: "127.0.0.1",
                    RISU_SAVE_DIR: savePath,
                    RISU_LOG_LEVEL: "info",
                },
            },
            (chunk) => {
                if (process.env.DEBUG) process.stderr.write(chunk);
                if (listening) return;
                output += chunk;
                listening =
                    output.includes(`[Server] ${baseURL}/\n`) && output.includes(`[Server] Storage: ${savePath}\n`);
            },
        );
        await waitForHttp(`${baseURL}/api/test_auth`, server, 30_000, () => listening);
        return { baseURL, workDir, stop: cleanup };
    } catch (error) {
        await cleanup();
        throw error;
    }
}

/**
 * Drops inherited listener, store, diagnostics, dev override, password seed and preload settings.
 * Pins RISU_SAVE_DIR to the fresh work directory's save/. The store starts empty and authentication
 * runs normally unless serverEnv explicitly overrides it.
 * `stop()` ends both the server and Vite and deletes the work directory.
 *
 * `restartServer({ signal, serverEnv })` stops the server (SIGTERM by default, for graceful shutdown) and starts it again over
 * the same `save/`, leaving the dev server running: for checks of what a server start does to
 * stored data. Pass `signal: "SIGKILL"` to check crash recovery without a final checkpoint.
 * Restart environment overrides merge into the original serverEnv (including its egress guard) for that start only.
 *
 * `serverEnv` adds variables to the server's environment only (e.g. `NODE_OPTIONS` with an `--import`
 * preload for a check's harness). Without its own `NODE_OPTIONS` the server gets the egress guard:
 * no public service is reached (`deniedEgress()` lists what was refused).
 *
 * @param {{ serverPort?: number, vitePort?: number, log?: (text: string) => void, serverEnv?: Record<string, string> }} [options]
 * @returns {Promise<{ baseURL: string, serverURL: string, workDir: string, deniedEgress: () => Promise<string[]>, restartServer: (options?: { signal?: NodeJS.Signals, serverEnv?: Record<string, string> }) => Promise<void>, stop: () => Promise<void> }>}
 */
export async function startStack({ serverPort = 6101, vitePort = 5201, log, serverEnv = {} } = {}) {
    const workDir = await mkdtemp(path.join(os.tmpdir(), "risu-playwright-"));
    const deniedFile = path.join(workDir, "denied-egress.log");
    // A listener pinned to IPv4 cannot answer localhost when Node resolves it to ::1.
    const host = serverEnv.RISU_HOST?.trim() ?? "";
    const serverURL = `http://${isIPv4(host) && host.startsWith("127.") ? host : "localhost"}:${serverPort}`;
    const baseURL = `http://localhost:${vitePort}`;
    // The listener and the storage are the harness's own, whatever the shell exports for
    // `pnpm dev:agent` (`server/src/listenConfig.ts`): the store stays in `workDir`, auth is real.
    const inheritedEnv = serverEnvironment();
    const startServer = (overrides = {}) =>
        run(
            process.execPath,
            [path.join(repoRoot, "server/src/main.ts")],
            {
                cwd: workDir,
                env: {
                    ...inheritedEnv,
                    ...serverEnv,
                    ...overrides,
                    PORT: String(serverPort),
                    RISU_SAVE_DIR: path.join(workDir, "save"),
                },
            },
            log,
        );
    let server;
    let vite;
    try {
        await prepareServerDirectory(workDir);
        if (!serverEnv.NODE_OPTIONS) {
            const guard = path.join(workDir, "egress-guard.mjs");
            await writeFile(guard, egressGuard(deniedFile));
            serverEnv = { ...serverEnv, NODE_OPTIONS: `--import=${guard}` };
        }
        server = await startServer();
        await waitForHttp(`${serverURL}/api/test_auth`, server, 30_000);
        vite = await run(
            path.join(repoRoot, "node_modules/.bin/vite"),
            ["--port", String(vitePort), "--strictPort"],
            { cwd: repoRoot, env: { ...process.env, RISU_DEV_SERVER: serverURL } },
            log,
        );
        await waitForHttp(`${baseURL}/`, vite, 60_000);
    } catch (error) {
        await stop(vite);
        await stop(server);
        await rm(workDir, { recursive: true, force: true });
        throw error;
    }
    return {
        baseURL,
        serverURL,
        workDir,
        async deniedEgress() {
            return (await readFile(deniedFile, "utf8").catch(() => "")).split("\n").filter(Boolean);
        },
        async restartServer({ signal = "SIGTERM", serverEnv: overrides } = {}) {
            await stop(server, signal);
            server = await startServer(overrides);
            await waitForHttp(`${serverURL}/api/test_auth`, server, 30_000);
        },
        async stop() {
            await stop(vite);
            await stop(server);
            await rm(workDir, { recursive: true, force: true });
        },
    };
}

/**
 * Records the body bytes of every app response (`/api/…`, `/proxy2`) that `page` receives from now on, for a
 * check that searches the browser's traffic. `response.body()` and a copy read in the page leave gaps: the
 * browser keeps no body of a response the app cuts off, and an abort fails the page's copy even after the
 * app has read its own (every bounded read ends with one). The protocol's data stream holds what arrived.
 *
 * `finish()` waits up to 15 s for open responses and gives
 * - `responses`: `{ url, state, body }` each, `state` being "whole", "cut off" (`body` holds every byte the page
 *   got before the end), "unread" (bytes arrived that `body` lacks) or "open";
 * - `gaps`: the URLs of which the check cannot say what they carried: a response the context saw and the page's
 *   session did not, one that is unread or open, or a path of which no response came whole.
 *
 * @param {import("playwright-core").Page} page
 * @param {string} baseURL
 */
export async function recordAppResponses(page, baseURL) {
    const { origin } = new URL(baseURL);
    const isApp = (href) => {
        const url = new URL(href);
        return url.origin === origin && /^\/(api\/|proxy2$)/.test(url.pathname);
    };
    const seen = new Map();
    page.context().on("response", (response) => {
        const url = response.url();
        // A service worker's own request counts for nothing: its bytes reach the page as the page's response.
        if (isApp(url)) seen.set(url, (seen.get(url) ?? 0) + (response.request().serviceWorker() ? 0 : 1));
    });
    const session = await page.context().newCDPSession(page);
    const requests = new Map();
    const on = (event, handle) =>
        session.on(event, (params) => {
            const request = requests.get(params.requestId);
            if (request) handle(request, params);
        });
    session.on("Network.requestWillBeSent", ({ requestId, request: { url, method } }) => {
        if (!isApp(url)) return;
        // Refused for a response that has ended by then; the browser still keeps the body of that one.
        const buffered = session.send("Network.streamResourceContent", { requestId }).then(
            ({ bufferedData }) => bufferedData,
            () => "",
        );
        requests.set(requestId, { url, method, answered: false, expected: 0, announced: 0, buffered, chunks: [] });
    });
    on("Network.responseReceived", (request, { response }) => {
        request.answered = true;
        // A body that a service worker or the cache gives is not announced; its header still tells of it.
        const length = Object.entries(response.headers).find(([name]) => name.toLowerCase() === "content-length");
        if (request.method !== "HEAD" && response.status === 200) request.expected = Number(length?.[1] ?? 0);
    });
    on("Network.dataReceived", (request, { dataLength, data }) => {
        request.announced += dataLength;
        if (data) request.chunks.push(data);
    });
    const end =
        (cutOff) =>
        (request, { requestId }) => {
            request.ended = (async () => {
                const chunks = [await request.buffered, ...request.chunks];
                const streamed = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk, "base64")));
                const kept = await session.send("Network.getResponseBody", { requestId }).then(
                    ({ body, base64Encoded }) => Buffer.from(body, base64Encoded ? "base64" : "utf8"),
                    () => Buffer.alloc(0),
                );
                request.body = kept.length > streamed.length ? kept : streamed;
                const received = request.announced || (cutOff ? 0 : request.expected);
                request.state = request.body.length < received ? "unread" : cutOff ? "cut off" : "whole";
            })();
        };
    on("Network.loadingFinished", end(false));
    on("Network.loadingFailed", end(true));
    await session.send("Network.enable");
    return {
        async finish() {
            const answered = () => [...requests.values()].filter((request) => request.answered);
            for (const deadline = Date.now() + 15_000; Date.now() < deadline;) {
                if (answered().every((request) => request.ended)) break;
                await page.waitForTimeout(100);
            }
            await Promise.all(answered().map((request) => request.ended));
            await session.detach();
            const responses = answered().map(({ url, state = "open", body = Buffer.alloc(0) }) => ({
                url,
                state,
                body,
            }));
            const whole = new Set(
                responses.filter(({ state }) => state === "whole").map(({ url }) => new URL(url).pathname),
            );
            const gaps = [...seen]
                .map(([url, count]) => ({
                    url,
                    count,
                    states: responses.filter((response) => response.url === url).map(({ state }) => state),
                }))
                .filter(
                    ({ url, count, states }) =>
                        states.length < count ||
                        states.some((state) => state === "unread" || state === "open") ||
                        !whole.has(new URL(url).pathname),
                );
            return { responses, gaps };
        },
    };
}

/**
 * Clears safe boot's counter of unsettled boots (`risu.safeBoot.attempts`, `src/ts/safeBoot.ts`)
 * before every page load in `target`. A boot settles 10 s after loading, and the tabs of one context
 * share the counter, so a check that opens or reloads the app three times within that window would
 * otherwise boot safe (plugins and custom CSS off) behind its notice dialog.
 *
 * @param {import("playwright-core").BrowserContext | import("playwright-core").Page} target
 */
export async function clearSafeBootAttempts(target) {
    await target.addInitScript(() => {
        // Every document runs this: one without an origin (`about:blank`) throws on reading the storage.
        if (window.origin !== "null") localStorage.removeItem("risu.safeBoot.attempts");
    });
}

/**
 * Opens the app in `page`, answers the node-password prompts (set on a fresh server, input on a new
 * browser context), and resolves once `loadedStore` is true. Vite may reload the page once while it
 * optimizes dependencies, so the prompt can appear again; it is answered each time.
 *
 * @param {import("playwright-core").Page} page
 * @param {string} baseURL
 * @param {string} [password]
 */
export async function openApp(page, baseURL, password = "playwright") {
    await page.goto(baseURL);
    const deadline = Date.now() + 120_000;
    while (Date.now() < deadline) {
        const loaded = await page
            .evaluate(async () => {
                const stores = await import("/src/ts/stores.svelte.ts");
                let value = false;
                stores.loadedStore.subscribe((v) => (value = v))();
                return value;
            })
            .catch(() => false);
        if (loaded) {
            return;
        }
        const input = page.locator("input:visible").first();
        const ok = page.getByRole("button", { name: "OK", exact: true });
        if ((await ok.count()) > 0 && (await input.count()) > 0) {
            await input.fill(password);
            await ok.first().click();
        }
        await page.waitForTimeout(500);
    }
    throw new Error("The app did not finish loading within 120 s");
}

/**
 * Opens a character's chat through the UI: the sidebar click selects the character, which lands on
 * its closed-chat screen (`ClosedChatScreen`), and "Open most recent chat" opens its selected chat.
 * The UI only, so it works against the built app too. The character must not be the selected one
 * (after `openApp` at the app's root, or from another character): selecting it again keeps its chat
 * as it was, and a reload of a `/chat/:chaId/:chatId` URL opens that chat by itself.
 *
 * @param {import("playwright-core").Page} page
 * @param {string} chaId
 */
export async function openCharacterChat(page, chaId) {
    await page.locator(`[data-char-id="${chaId}"]`).first().click();
    await page.getByRole("button", { name: /Open most recent chat/ }).click();
}
