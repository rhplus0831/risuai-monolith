// @vitest-environment node
import { getEventListeners } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
    NO_GENERATION_HOOKS,
    type CallbackResult,
    type GenerationNotice,
    type GenerationQuestion,
} from "../../../shared/jobs.ts";
import { RESOURCE_KIND, SINGLETON_RESOURCE_ID } from "../../../shared/resources.ts";
import { createKindRegistry, DEFAULT_RESOURCE_KINDS } from "../data/kinds.ts";
import { createResourceStore } from "../data/resourceStore.ts";
import { createSnapshotManager } from "../data/snapshots.ts";
import { createChannelHub } from "../jobs/channel.ts";
import { createGenerationJobs, type RunningJob } from "../jobs/generationJobs.ts";
import { createGenerationLock } from "../jobs/generationLock.ts";
import { loadJobScope, type JobScope } from "../jobs/jobScope.ts";
import { createLuaBindings, LuaJobFatalError } from "../lua/bindings.ts";
import { MAX_TOOL_LIST_BYTES, MAX_TOOL_LIST_TOOLS, type McpClient } from "../mcp/client.ts";
import { callDiceTool, MAX_DICE_NOTATION_CHARS, MAX_DICE_PER_CALL, rollDice } from "../mcp/dice.ts";
import {
    createJobTools,
    createJobToolState,
    type JobToolServices,
    MAX_JOB_TOOL_CALLS,
    TAB_ATTACH_GRACE_MS,
    TAB_MCP_TIMEOUT_MS,
} from "../mcp/jobTools.ts";
import { createMcpRegistry } from "../mcp/registry.ts";
import type { HostContext } from "../scripts/workerPool.ts";
import {
    accepted,
    type Handler,
    ioOf,
    json,
    methods,
    priv,
    recorder,
    rpcAnswer,
    streamable,
    tool,
} from "./mcpTestHarness.ts";
import { installSnapshot } from "./stagedRestore.ts";
import { waitFor } from "./testSupport.ts";

// The server job's MCP registry, tool set, and owner questions, including credential persistence
// and cancellation through the job channel and Lua bindings.

vi.mock("node:crypto", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:crypto")>();
    let id = 0;
    return { ...actual, randomUUID: () => `00000000-0000-4000-8000-${(++id).toString(16).padStart(12, "0")}` };
});

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
const kind = (name: string) => kinds.get(name)!;

/** A store with its materialized singletons, in memory. */
function memoryStore() {
    return createResourceStore({ file: ":memory:", kinds });
}

describe("createMcpRegistry", () => {
    it("shares one client per identifier, keeps a leased client past the idle time, closes an idle one after its release, and replaces a closed one", async () => {
        // Fake from the first lease on, so every idle timer is one the test advances.
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        const store = memoryStore();
        const server = recorder(streamable());
        const registry = createMcpRegistry({ store, kinds, fetchImpl: server.fetchImpl, idleMs: 40 });
        registry.sync("e1");
        const seen: McpClient[] = [];
        await registry.use("id", "http://mcp.test/mcp", async (mcp) => {
            seen.push(mcp);
            await mcp.checkHandshake(ioOf());
        });
        await registry.use("id", "http://mcp.test/mcp", async (mcp) => {
            seen.push(mcp);
        });
        expect(seen[1]).toBe(seen[0]);
        expect(methods(server.calls)).toEqual(["initialize", "notifications/initialized"]);
        await registry.use("id", "http://mcp.test/mcp", async (mcp) => {
            await vi.advanceTimersByTimeAsync(90);
            expect(mcp.isClosed).toBe(false);
            expect(mcp).toBe(seen[0]);
        });
        // Idle from the release on: open just before the idle time, closed at it.
        await vi.advanceTimersByTimeAsync(39);
        expect(seen[0].isClosed).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        expect(seen[0].isClosed).toBe(true);
        await registry.use("id", "http://mcp.test/mcp", async (mcp) => {
            seen.push(mcp);
        });
        expect(seen[2]).not.toBe(seen[0]);
        expect(seen[2].isClosed).toBe(false);

        // The same epoch keeps the clients; a new one closes every client.
        registry.sync("e1");
        expect(seen[2].isClosed).toBe(false);
        registry.sync("e2");
        expect(seen[2].isClosed).toBe(true);
        await registry.use("id", "http://mcp.test/mcp", async (mcp) => {
            seen.push(mcp);
        });
        expect(seen[3]).not.toBe(seen[2]);
        registry.dispose();
        expect(seen[3].isClosed).toBe(true);
        await expect(registry.use("id", "http://mcp.test/mcp", async () => {})).rejects.toThrow("shutting down");
        store.close();
    });

    it("does not resurrect a removed grant or overwrite any newer grant field after cancellation", () => {
        const store = memoryStore();
        const registry = createMcpRegistry({ store, kinds });
        const refreshKind = kind(RESOURCE_KIND.authRefreshes);
        const identifier = "http://mcp.test/mcp";
        const previous = { clientId: "c", clientSecret: "s", refreshToken: "r1", tokenUrl: "http://mcp.test/token" };
        const rotated = { ...previous, refreshToken: "r2" };
        const other = { url: "other", refreshToken: "keep" };
        try {
            for (const field of ["clientId", "clientSecret", "refreshToken", "tokenUrl"] as const) {
                const newer = { url: identifier, ...previous, [field]: "new-value" };
                store.put(refreshKind, "main", [newer, other], store.get(refreshKind, "main")!.revision);
                registry.writeRotatedRefresh(identifier, rotated, previous, store.epoch());
                expect(store.get(refreshKind, "main")!.data).toEqual([newer, other]);
            }
            store.put(refreshKind, "main", [other], store.get(refreshKind, "main")!.revision);
            registry.writeRotatedRefresh(identifier, rotated, previous, store.epoch());
            expect(store.get(refreshKind, "main")!.data).toEqual([other]);
        } finally {
            registry.dispose();
            store.close();
        }
    });

    it("refuses a late rotation from the epoch replaced by a restore even if the grant still matches", async () => {
        const dir = mkdtempSync(path.join(os.tmpdir(), "risu-refresh-epoch-"));
        const store = memoryStore();
        const registry = createMcpRegistry({ store, kinds });
        const refreshKind = kind(RESOURCE_KIND.authRefreshes);
        const identifier = "http://mcp.test/mcp";
        const previous = { refreshToken: "r1", tokenUrl: "http://mcp.test/token" };
        try {
            store.put(
                refreshKind,
                "main",
                [{ url: identifier, ...previous }],
                store.get(refreshKind, "main")!.revision,
            );
            const epoch = store.epoch();
            const backup = path.join(dir, "snapshot.sqlite");
            await store.backupTo(backup);
            await installSnapshot(store, backup, kinds);
            registry.sync(store.epoch());
            expect(store.epoch()).not.toBe(epoch);
            registry.writeRotatedRefresh(identifier, { ...previous, refreshToken: "r2" }, previous, epoch);
            expect(store.get(refreshKind, "main")!.data).toEqual([{ url: identifier, ...previous }]);
        } finally {
            registry.dispose();
            store.close();
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it("replaces every authRefreshes entry of the identifier in place and keeps the others, appends a new one, and the client reads the stored entry", async () => {
        const store = memoryStore();
        const refreshKind = kind(RESOURCE_KIND.authRefreshes);
        // The store materializes the singleton: the registry relies on it.
        const row = store.get(refreshKind, SINGLETON_RESOURCE_ID);
        expect(row).not.toBeNull();
        const list = [
            { url: "http://a.test/mcp", refreshToken: "1", tokenUrl: "http://a.test/token" },
            { url: "http://b.test/mcp", refreshToken: "2", tokenUrl: "http://b.test/token" },
            { url: "http://a.test/mcp", refreshToken: "3", tokenUrl: "http://a.test/token" },
        ];
        store.applyChanges({
            ops: [{ kind: refreshKind, id: SINGLETON_RESOURCE_ID, baseRevision: row!.revision, data: list }],
        });
        const refreshes: Record<string, string>[] = [];
        const server = recorder((call, index) => {
            if (call.url === "http://mcp.test/token") {
                refreshes.push(Object.fromEntries(new URLSearchParams(call.raw)));
                return json({ access_token: "refreshed" });
            }
            return call.headers.authorization === "Bearer refreshed"
                ? streamable()(call, index)
                : json({ error: "unauthorized" }, 401);
        });
        const registry = createMcpRegistry({ store, kinds, fetchImpl: server.fetchImpl });

        const replaced = registry.refreshChanges("http://a.test/mcp", {
            clientId: "c",
            refreshToken: "9",
            tokenUrl: "http://mcp.test/token",
        });
        const current = store.get(refreshKind, SINGLETON_RESOURCE_ID)!;
        expect(replaced.ops).toEqual([
            {
                kind: refreshKind,
                id: SINGLETON_RESOURCE_ID,
                baseRevision: current.revision,
                data: [
                    { url: "http://a.test/mcp", clientId: "c", refreshToken: "9", tokenUrl: "http://mcp.test/token" },
                    { url: "http://b.test/mcp", refreshToken: "2", tokenUrl: "http://b.test/token" },
                ],
            },
        ]);
        store.applyChanges(replaced as never);
        const appended = registry.refreshChanges("http://c.test/mcp", { refreshToken: "c" });
        expect((appended.ops![0] as { data: unknown[] }).data).toEqual([
            { url: "http://a.test/mcp", clientId: "c", refreshToken: "9", tokenUrl: "http://mcp.test/token" },
            { url: "http://b.test/mcp", refreshToken: "2", tokenUrl: "http://b.test/token" },
            { url: "http://c.test/mcp", refreshToken: "c" },
        ]);

        // The client of identifier `a` refreshes with the entry as stored now.
        await registry.use("http://a.test/mcp", "http://mcp.test/mcp", (mcp) => mcp.checkHandshake(ioOf()));
        expect(refreshes).toEqual([
            { grant_type: "refresh_token", refresh_token: "9", client_id: "c", client_secret: "" },
        ]);
        registry.dispose();
        store.close();
    });
});

describe("createJobTools", () => {
    function ctxOf(signal = new AbortController().signal): HostContext {
        return { access: "lowLevel", signal, regex: async () => ({ value: false }) };
    }
    function fakeJob(
        options: {
            attached?: () => boolean;
            mcpTools?: string[];
            signal?: AbortSignal;
            write?: RunningJob["write"];
        } = {},
    ): RunningJob {
        return {
            id: "job",
            hooks: { ...NO_GENERATION_HOOKS, mcpTools: options.mcpTools ?? [] },
            ownerAttached: options.attached ?? (() => true),
            signal: options.signal ?? new AbortController().signal,
            write:
                options.write ??
                (() => {
                    throw new Error("no write in this test");
                }),
        } as unknown as RunningJob;
    }
    /** A scope whose enabled modules name `urls`, in that order. */
    function fakeScope(urls: string[], options: { secret?: string } = {}): JobScope {
        return {
            characterId: "c",
            chatId: "k",
            db: {
                characters: [{ chaId: "c", chats: [{ id: "k" }] }],
                personas: [],
                enabledModules: urls.map((_, index) => `m${index}`),
                modules: urls.map((url, index) => ({ id: `m${index}`, name: `m${index}`, mcp: { url } })),
            },
            request: { db: options.secret ? { openAIKey: options.secret } : {} },
        } as unknown as JobScope;
    }
    type Answer = CallbackResult | { ok: true; value: unknown } | { ok: false; error: string } | Error;
    type Callback = (name: string, payload: unknown) => Answer | undefined;
    /** Recording services; `callbacks` answers `tryCallback` (an Error is a latched fatal outcome). */
    function fakeServices(options: { callbacks?: Callback; code?: string } = {}) {
        const log = {
            callbacks: [] as { name: string; payload: unknown; timeoutMs?: number }[],
            notices: [] as GenerationNotice[],
            questions: [] as { question: GenerationQuestion; signal?: AbortSignal }[],
        };
        let fatal: Error | null = null;
        const services: JobToolServices = {
            fence(ctx) {
                if (fatal) {
                    throw fatal;
                }
                if (ctx?.signal.aborted) {
                    fatal = new Error("request aborted");
                    throw fatal;
                }
            },
            latch(error) {
                fatal ??= error instanceof Error ? error : new Error(String(error));
                return fatal;
            },
            async ask(question, _ctx, askOptions) {
                log.questions.push({ question, signal: askOptions?.signal });
                return options.code ?? "code-1";
            },
            notice(notice) {
                log.notices.push(notice);
            },
            async tryCallback(name, payload, _ctx, callbackOptions) {
                log.callbacks.push({ name, payload, timeoutMs: callbackOptions?.timeoutMs });
                const answer = options.callbacks?.(name, payload);
                if (answer === undefined) {
                    return { ok: false, error: "nothing registered" };
                }
                if (answer instanceof Error) {
                    throw services.latch(answer);
                }
                return answer as { ok: true; value: unknown } | { ok: false; error: string };
            },
            // The internal MCPs' services: inert, no test here calls an internal tool other than dice.
            refresh: () => false,
            request: async () => {
                throw new Error("no request in this test");
            },
            getChatVar: () => "",
            setChatVar: () => false,
            embeddings: () => {
                throw new Error("no embeddings in this test");
            },
        };
        return { services, log, fatal: () => fatal };
    }
    function registryOver(handler: Handler, store = memoryStore()) {
        const server = recorder(handler);
        return { server, store, registry: createMcpRegistry({ store, kinds, fetchImpl: server.fetchImpl }) };
    }

    const credential = "MCP_TEST_CREDENTIAL";
    function toolsOver(
        identifier: string,
        options: {
            secret?: string;
            handler?: Handler;
            callbacks?: Callback;
        } = {},
    ) {
        const { registry, store, server } = registryOver(options.handler ?? (() => accepted()));
        const { services, log } = fakeServices({ callbacks: options.callbacks });
        const tools = createJobTools({
            job: fakeJob({ mcpTools: identifier.startsWith("plugin:") ? [identifier] : [] }),
            scope: fakeScope([identifier], { secret: options.secret }),
            state: createJobToolState(),
            registry,
            store,
            kinds,
            services,
        });
        const dispose = () => {
            registry.dispose();
            store.close();
        };
        return { dispose, server, log, tools };
    }

    it("skips discovery callbacks for registered plugin identifiers that carry a stored credential", async () => {
        const { tools, log, dispose } = toolsOver(`plugin:${credential}`, {
            secret: credential,
            callbacks: () => ({ ok: true, value: [tool("picker")] }),
        });
        try {
            const { descriptors } = await tools.list(ctxOf());
            expect(log.callbacks).toEqual([]);
            expect(descriptors).toEqual([]);
        } finally {
            dispose();
        }
    });

    it("refuses to post a call for an advertised tool named with a stored credential", async () => {
        const { tools, server, dispose } = toolsOver("http://mcp.test/mcp", {
            secret: credential,
            handler: streamable({ pages: [[tool(credential)]] }),
        });
        const ctx = ctxOf();
        try {
            const set = await tools.list(ctx);
            expect(set.descriptors.map(({ name }) => name)).toEqual([credential]);
            expect(await tools.call(set, credential, {}, ctx)).toEqual([
                { type: "text", text: expect.stringContaining("The tool call carries a stored credential") },
            ]);
            expect(methods(server.calls)).not.toContain("tools/call");
        } finally {
            dispose();
        }
    });

    it("masks stored credentials in a tab tool's failure message", async () => {
        const { tools, dispose } = toolsOver("internal:fs", {
            secret: credential,
            callbacks: (name) =>
                name === "mcpList"
                    ? { ok: true, value: [tool("picker")] }
                    : { ok: false, error: `picker failed: ${credential}` },
        });
        const ctx = ctxOf();
        try {
            const set = await tools.list(ctx);
            expect(await tools.call(set, "picker", {}, ctx)).toEqual([
                { type: "text", text: "Tool call failed with error: picker failed: [redacted]" },
            ]);
        } finally {
            dispose();
        }
    });

    it("rejects a tab tool descriptor one byte over the listing budget", async () => {
        const descriptor = { ...tool("picker"), description: "" };
        descriptor.description = "x".repeat(MAX_TOOL_LIST_BYTES + 1 - Buffer.byteLength(JSON.stringify(descriptor)));
        const { tools, dispose } = toolsOver("internal:fs", {
            callbacks: () => ({ ok: true, value: [descriptor] }),
        });
        try {
            await expect(tools.list(ctxOf())).rejects.toThrow("The tool list is too large");
        } finally {
            dispose();
        }
    });

    it("keeps resource links and text when an answer includes an unfamiliar block type", async () => {
        const link = { type: "resource_link", uri: "test://item", name: "item" };
        const text = { type: "text", text: "details" };
        const { tools, dispose } = toolsOver("internal:fs", {
            callbacks: (name) => ({
                ok: true,
                value: name === "mcpList" ? [tool("picker")] : [link, { type: "new_format" }, text],
            }),
        });
        const ctx = ctxOf();
        try {
            const set = await tools.list(ctx);
            expect(await tools.call(set, "picker", {}, ctx)).toEqual([link, text]);
        } finally {
            dispose();
        }
    });

    it("replaces an entire tool result when any entry is malformed", async () => {
        const { tools, dispose } = toolsOver("internal:fs", {
            callbacks: (name) => ({
                ok: true,
                value:
                    name === "mcpList"
                        ? [tool("picker")]
                        : [
                              { type: "text", text: "valid" },
                              { type: "text", text: 7 },
                          ],
            }),
        });
        const ctx = ctxOf();
        try {
            const set = await tools.list(ctx);
            expect(await tools.call(set, "picker", {}, ctx)).toEqual([
                {
                    type: "text",
                    text: "Tool call failed with error: The tool answered a value that is not tool content",
                },
            ]);
        } finally {
            dispose();
        }
    });

    /** Dispatches by host: `mcp.test` and `second.test` are streamable servers. */
    const twoServers: Handler = (call, index) =>
        call.url.startsWith("http://second.test/")
            ? streamable({ pages: [[tool("echo"), tool("other")]] })(call, index)
            : streamable({ pages: [[tool("echo")]] })(call, index);

    it("preserves a spent refresh grant after cancelling a real job and refreshes the next client with the replacement", async () => {
        vi.useFakeTimers();
        const dir = mkdtempSync(path.join(os.tmpdir(), "risu-refresh-job-"));
        const lock = createGenerationLock();
        const store = createResourceStore({ file: ":memory:", kinds, guard: lock });
        const snapshots = createSnapshotManager({ store, dir });
        const identifier = "http://mcp.test/mcp";
        const stored = { clientId: "c1", clientSecret: "s1", refreshToken: "r1", tokenUrl: "http://mcp.test/token" };
        const other = { url: "http://other.test/mcp", refreshToken: "untouched" };
        const refreshKind = kind(RESOURCE_KIND.authRefreshes);
        store.put(
            refreshKind,
            "main",
            [{ url: identifier, ...stored }, other],
            store.get(refreshKind, "main")!.revision,
        );
        const grants: string[] = [];
        let release!: () => void;
        let grantSignal: AbortSignal | undefined;
        const server = recorder((call, index) => {
            if (call.url === stored.tokenUrl) {
                const refresh = new URLSearchParams(call.raw).get("refresh_token")!;
                grants.push(refresh);
                if (refresh === "r1") {
                    grantSignal = call.signal;
                    return new Promise<Response>((resolve) => {
                        release = () => resolve(json({ access_token: "a1", refresh_token: "r2" }));
                    });
                }
                expect(refresh).toBe("r2");
                return json({ access_token: "a2", refresh_token: "r3" });
            }
            return call.headers.authorization === "Bearer a2" ? streamable()(call, index) : json({}, 401);
        });
        const registry = createMcpRegistry({ store, kinds, fetchImpl: server.fetchImpl });
        let original!: McpClient;
        await registry.use(identifier, identifier, async (client) => {
            original = client;
        });
        let finished = false;
        let failure: unknown;
        const jobs = createGenerationJobs({
            store,
            kinds,
            snapshots,
            gate: snapshots.gate,
            lock,
            authorize: async () => true,
            runner: async (job) => {
                const tools = createJobTools({
                    job,
                    scope: fakeScope([identifier]),
                    state: createJobToolState(),
                    registry,
                    store,
                    kinds,
                    services: fakeServices().services,
                });
                try {
                    await tools.list(ctxOf(job.signal));
                } catch (error) {
                    failure = error;
                    throw error;
                } finally {
                    finished = true;
                }
            },
        });
        const firstId = (name: string) => (store.get(kind(name), "main")!.data as { id: string }[])[0].id;
        const ids = {
            presetId: firstId("presets"),
            modelPresetId: firstId("modelPresets"),
            personaId: firstId("personas"),
        };
        store.applyChanges({
            ops: [{ kind: kind("characters"), id: "c", baseRevision: null, data: { chaId: "c", name: "C" } }],
            chats: [
                {
                    characterId: "c",
                    chatId: "k",
                    baseRevision: null,
                    ops: [
                        {
                            op: "create",
                            chat: {
                                name: "K",
                                message: [],
                                modelPresetId: ids.modelPresetId,
                                promptPresetId: ids.presetId,
                                bindedPersona: ids.personaId,
                            } as never,
                        },
                    ],
                },
            ],
        });
        const wait = async (ready: () => boolean) => {
            for (let i = 0; i < 1000 && !ready(); i++) await Promise.resolve();
            expect(ready()).toBe(true);
        };
        try {
            const created = jobs.create(
                {
                    kind: "send",
                    clientId: "tab",
                    context: {
                        characterId: "c",
                        chatId: "k",
                        ...ids,
                        input: "",
                        chatRevision: store.chatRevision("c", "k")!,
                    },
                },
                store.epoch(),
            );
            expect(created.ok).toBe(true);
            if (!created.ok) throw new Error(JSON.stringify(created));
            await wait(() => grants.length === 1);
            expect(
                jobs.stop({ characterId: "c", chatId: "k", jobId: created.jobId, clientId: "tab" }, store.epoch()).ok,
            ).toBe(true);
            await wait(() => finished);
            expect(failure).toBe("aborted");
            expect(grantSignal?.aborted).toBe(false);
            release();
            await wait(
                () => (store.get(refreshKind, "main")!.data as { refreshToken: string }[])[0].refreshToken === "r2",
            );
            expect(store.get(refreshKind, "main")!.data).toEqual([
                { url: identifier, ...stored, refreshToken: "r2" },
                other,
            ]);
            expect(priv(original).accessToken).toBeNull();
            original.destroy();
            await registry.use(identifier, identifier, (client) =>
                client.checkHandshake(
                    ioOf({
                        writeRefresh(entry, previous) {
                            store.applyChanges(registry.refreshChanges(identifier, entry, previous));
                        },
                    }),
                ),
            );
            expect(grants).toEqual(["r1", "r2"]);
            expect(store.get(refreshKind, "main")!.data).toEqual([
                { url: identifier, ...stored, refreshToken: "r3" },
                other,
            ]);
        } finally {
            release?.();
            jobs.beginShutdown();
            await jobs.drain();
            jobs.dispose();
            registry.dispose();
            await snapshots.stop();
            store.close();
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it("offers dice, the remotes, and a stdio URL in module order, each identifier once, routes a name to its first MCP, and warns for what it does not serve", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const { registry, server, store } = registryOver(twoServers);
        const urls = [
            "internal:dice",
            "http://mcp.test/mcp",
            "internal:dice",
            "internal:aiaccess",
            "internal:unknown",
            'stdio:{"url":"http://second.test/mcp"}',
            "ftp://nowhere.test",
            "plugin:unlisted",
            "http://mcp.test/mcp",
        ];
        const state = createJobToolState();
        const tools = createJobTools({
            job: fakeJob(),
            scope: fakeScope(urls),
            state,
            registry,
            store,
            kinds,
            services: fakeServices().services,
        });
        const set = await tools.list(ctxOf());
        expect(set.descriptors.map((d) => d.name)).toEqual(["rollDice", "echo", "runLLM", "other"]);
        expect(set.routes.get("rollDice")).toMatchObject({ kind: "local", identifier: "internal:dice" });
        expect(set.routes.get("runLLM")).toMatchObject({ kind: "local", identifier: "internal:aiaccess" });
        expect(set.routes.get("echo")).toMatchObject({
            kind: "remote",
            identifier: "http://mcp.test/mcp",
            url: "http://mcp.test/mcp",
        });
        expect(set.routes.get("other")).toMatchObject({
            kind: "remote",
            identifier: 'stdio:{"url":"http://second.test/mcp"}',
            url: "http://second.test/mcp",
        });
        // One handshake per remote, none repeated for the duplicate identifier.
        expect(server.calls.filter((call) => call.rpc?.method === "initialize").map((call) => call.url)).toEqual([
            "http://mcp.test/mcp",
            "http://second.test/mcp",
        ]);
        const warned = warn.mock.calls.map((call) => String(call[1]));
        expect(warned).toEqual([
            "internal:unknown is not a known internal MCP",
            "MCP: Failed to initialize ftp://nowhere.test: Invalid MCP URL",
            "MCP: Failed to initialize plugin:unlisted: Invalid MCP URL",
        ]);
        expect(state.warned).toBe(true);
        registry.dispose();
    });

    it("lists equivalent tool schemas once across job MCPs and retains a distinct same-name descriptor", async () => {
        const first = tool("echo");
        const duplicate = { ...first, inputSchema: { properties: {}, type: "object" } };
        const conflict = { ...first, description: "Echo a number" };
        const primary = "http://mcp.test/mcp";
        const secondary = "http://second.test/mcp";
        const { registry, store } = registryOver((call, index) =>
            streamable({ pages: [call.url === primary ? [first] : [duplicate, conflict]] })(call, index),
        );
        try {
            const tools = createJobTools({
                job: fakeJob(),
                scope: fakeScope([primary, secondary]),
                state: createJobToolState(),
                registry,
                store,
                kinds,
                services: fakeServices().services,
            });
            const { descriptors, routes } = await tools.list(ctxOf());
            expect(descriptors).toEqual([first, conflict]);
            expect(routes.get(first.name)).toMatchObject({ identifier: primary });
        } finally {
            registry.dispose();
        }
    });

    it("shares a failed handshake between overlapping jobs and lets the next job discover a recovered server", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        const serve = streamable();
        const { registry, store, server } = registryOver((call, index) =>
            index === 0 ? json({ error: "offline" }, 503) : serve(call, index),
        );
        const list = () =>
            createJobTools({
                job: fakeJob(),
                scope: fakeScope(["http://mcp.test/mcp"]),
                state: createJobToolState(),
                registry,
                store,
                kinds,
                services: fakeServices().services,
            }).list(ctxOf());
        try {
            const first = await Promise.all([list(), list()]);
            expect(first.map((set) => set.descriptors)).toEqual([[], []]);
            expect(methods(server.calls)).toEqual(["initialize"]);
            expect((await list()).descriptors).toEqual([tool("echo")]);
            expect(methods(server.calls)).toEqual([
                "initialize",
                "initialize",
                "notifications/initialized",
                "tools/list",
            ]);
        } finally {
            registry.dispose();
            store.close();
        }
    });

    it("skips a server whose handshake fails with a warning that names only the origin, while a tool list that fails after the handshake fails the build, which is not kept", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        let listing: "ok" | "repeat" = "repeat";
        const { registry, server, store } = registryOver((call, index) => {
            if (call.url.startsWith("http://down.test/")) {
                return json({ error: "boom" }, 500);
            }
            if (call.rpc?.method === "tools/list" && listing === "repeat") {
                return rpcAnswer(call, { result: { tools: [tool("echo")], nextCursor: "again" } });
            }
            return streamable()(call, index);
        });
        const state = createJobToolState();
        const urls = ["http://down.test/secret/path?key=1", "http://mcp.test/mcp"];
        const tools = createJobTools({
            job: fakeJob(),
            scope: fakeScope(urls),
            state,
            registry,
            store,
            kinds,
            services: fakeServices().services,
        });
        await expect(tools.list(ctxOf())).rejects.toThrow("repeats a cursor");
        expect(state.sets.size).toBe(0);
        expect(warn.mock.calls.map((call) => String(call[1]))).toEqual([
            "MCP: Failed to initialize http://down.test: MCP Handshake Failed",
        ]);
        listing = "ok";
        const set = await tools.list(ctxOf());
        expect(set.descriptors.map((d) => d.name)).toEqual(["echo"]);
        expect(state.sets.size).toBe(1);
        // The failed server was tried again by the second build (nothing of a failed build is kept).
        expect(server.calls.filter((call) => call.url.startsWith("http://down.test/"))).toHaveLength(2);
        registry.dispose();

        const command = createJobTools({
            job: fakeJob(),
            scope: fakeScope(['stdio:{"command":"npx","args":["x"]}']),
            state: createJobToolState(),
            registry,
            store,
            kinds,
            services: fakeServices().services,
        });
        await expect(command.list(ctxOf())).rejects.toThrow(/Failed to parse MCP JSON: .*stdio MCPs are not supported/);
    });

    it("builds the set once per identifier list for the job, shared by concurrent requests, with distinct keys for distinct lists", async () => {
        const { registry, server, store } = registryOver(twoServers);
        const state = createJobToolState();
        const services = fakeServices().services;
        const tools = createJobTools({
            job: fakeJob(),
            scope: fakeScope(["http://mcp.test/mcp"]),
            state,
            registry,
            store,
            kinds,
            services,
        });
        const [a, b] = await Promise.all([tools.list(ctxOf()), tools.list(ctxOf())]);
        expect(a).toBe(b);
        expect(await tools.list(ctxOf())).toBe(a);
        expect(server.calls.filter((call) => call.rpc?.method === "initialize")).toHaveLength(1);
        expect(server.calls.filter((call) => call.rpc?.method === "tools/list")).toHaveLength(1);
        expect([...state.sets.keys()]).toEqual([JSON.stringify(["http://mcp.test/mcp"])]);

        // Another run of the job (another preset's modules) gets its own set on the same state.
        const joined = createJobTools({
            job: fakeJob(),
            scope: fakeScope(["internal:dice\nhttp://mcp.test/mcp"]),
            state,
            registry,
            store,
            kinds,
            services,
        });
        const split = createJobTools({
            job: fakeJob(),
            scope: fakeScope(["internal:dice", "http://mcp.test/mcp"]),
            state,
            registry,
            store,
            kinds,
            services,
        });
        expect((await joined.list(ctxOf())).descriptors).toEqual([]);
        expect((await split.list(ctxOf())).descriptors.map((d) => d.name)).toEqual(["rollDice", "echo"]);
        expect(state.sets.size).toBe(3);

        // A request's own end does not end the job's build; the waiter is released.
        const waiting = new AbortController();
        const other = createJobTools({
            job: fakeJob(),
            scope: fakeScope(["http://second.test/mcp"]),
            state,
            registry,
            store,
            kinds,
            services: fakeServices().services,
        });
        const listing = other.list(ctxOf(waiting.signal));
        waiting.abort(new Error("request over"));
        await expect(listing).rejects.toThrow("request over");
        await waitFor(() => state.sets.size === 4);
        expect((await other.list(ctxOf())).descriptors.map((d) => d.name)).toEqual(["echo", "other"]);
        registry.dispose();
    });

    it("call: an unknown name, a tool's own failures as text results, a credential never sent, and a fatal outcome thrown", async () => {
        const secret = "sk-SECRET-7777";
        let answer: "ok" | "error" | "junk" = "ok";
        const { registry, server, store } = registryOver((call, index) =>
            streamable({
                onCall: (c) =>
                    answer === "error"
                        ? rpcAnswer(c, { error: { code: -32000, message: "tool exploded" } })
                        : rpcAnswer(c, {
                              result: { content: answer === "junk" ? "not a list" : [{ type: "text", text: "fine" }] },
                          }),
            })(call, index),
        );
        const fake = fakeServices();
        const job = fakeJob();
        const tools = createJobTools({
            job,
            scope: fakeScope(["internal:dice", "http://mcp.test/mcp"], { secret }),
            state: createJobToolState(),
            registry,
            store,
            kinds,
            services: fake.services,
        });
        const ctx = ctxOf();
        const set = await tools.list(ctx);
        expect(await tools.call(set, "nope", {}, ctx)).toEqual([
            { type: "text", text: "Tool nope not found on any MCP" },
        ]);
        const rolled = (await tools.call(set, "rollDice", { notation: "2d6+3" }, ctx))[0] as { text: string };
        expect(rolled.text).toMatch(/^Rolled 2d6\+3: \d+ \(Details: 2d6\+3: \[\d+, \d+\] \+3 = \d+\)$/);
        expect(await tools.call(set, "echo", { text: "a" }, ctx)).toEqual([{ type: "text", text: "fine" }]);
        answer = "error";
        expect((await tools.call(set, "echo", {}, ctx))[0]).toMatchObject({
            text: expect.stringContaining("Error calling echo"),
        });
        answer = "junk";
        expect(await tools.call(set, "echo", {}, ctx)).toEqual([
            { type: "text", text: "Tool call failed with error: The tool answered a value that is not tool content" },
        ]);
        expect(await tools.call(set, "rollDice", { notation: "5000d6" }, ctx)).toEqual([
            {
                type: "text",
                text: `Tool call failed with error: The notation rolls more than ${MAX_DICE_PER_CALL} dice`,
            },
        ]);

        const sent = server.calls.length;
        expect(await tools.call(set, "echo", { text: `use ${secret}` }, ctx)).toEqual([
            {
                type: "text",
                text: "Tool call failed with error: The tool call carries a stored credential; it is not sent",
            },
        ]);
        expect(await tools.call(set, secret, {}, ctx)).toEqual([
            { type: "text", text: `Tool ${secret} not found on any MCP` },
        ]);
        expect(server.calls).toHaveLength(sent);

        // A throw under the call (the registry shutting down) is the tool's failure, not the job's.
        registry.dispose();
        expect(await tools.call(set, "echo", {}, ctx)).toEqual([
            { type: "text", text: "Tool call failed with error: The server is shutting down" },
        ]);
        expect(fake.fatal()).toBeNull();
        // A latched failure and an aborted call throw out as they are.
        const aborted = new AbortController();
        aborted.abort(new Error("stop"));
        await expect(tools.call(set, "rollDice", { notation: "1d1" }, ctxOf(aborted.signal))).rejects.toThrow(
            "request aborted",
        );
        expect(fake.fatal()).not.toBeNull();
        await expect(tools.call(set, "rollDice", { notation: "1d1" }, ctx)).rejects.toBe(fake.fatal());
    });

    it("tab kinds: no tab within the grace offers nothing, an attached tab answers mcpList and mcpTool, and a callback's outcomes are classified", async () => {
        vi.useFakeTimers();
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const { registry, store } = registryOver(() => accepted());
        const detached = fakeServices();
        const away = createJobTools({
            job: fakeJob({ attached: () => false }),
            scope: fakeScope(["internal:fs", "plugin:p"]),
            state: createJobToolState(),
            registry,
            store,
            kinds,
            services: detached.services,
        });
        const listing = away.list(ctxOf());
        await vi.advanceTimersByTimeAsync(TAB_ATTACH_GRACE_MS + 200);
        expect((await listing).descriptors).toEqual([]);
        expect(detached.log.callbacks).toEqual([]);
        expect(warn.mock.calls.map((call) => String(call[1]))).toEqual([
            "internal:fs offers no tools to this job: no tab is connected",
            "MCP: Failed to initialize plugin:p: Invalid MCP URL",
        ]);
        vi.useRealTimers();

        let attached = true;
        let toolOutcome: Answer = { ok: true, value: [{ type: "text", text: "content" }] };
        const fake = fakeServices({
            callbacks: (name, payload) => {
                if (name === "mcpList") {
                    const identifier = (payload as { identifier: string }).identifier;
                    return {
                        ok: true,
                        value: [
                            {
                                name: `${identifier.startsWith("plugin:") ? "plugin" : "fs"}_read`,
                                description: "d",
                                inputSchema: {},
                            },
                            { name: 7 },
                            { name: "bad", inputSchema: "nope" },
                        ],
                    };
                }
                return toolOutcome;
            },
        });
        const tools = createJobTools({
            job: fakeJob({ attached: () => attached, mcpTools: ["plugin:p"] }),
            scope: fakeScope(["internal:fs", "plugin:p", "plugin:q", "internal:googlesearch"]),
            state: createJobToolState(),
            registry,
            store,
            kinds,
            services: fake.services,
        });
        const ctx = ctxOf();
        const set = await tools.list(ctx);
        expect(set.descriptors).toEqual([
            { name: "fs_read", description: "d", inputSchema: {} },
            { name: "plugin_read", description: "d", inputSchema: {} },
        ]);
        expect(fake.log.callbacks).toEqual([
            { name: "mcpList", payload: { identifier: "internal:fs" }, timeoutMs: TAB_MCP_TIMEOUT_MS },
            { name: "mcpList", payload: { identifier: "plugin:p" }, timeoutMs: TAB_MCP_TIMEOUT_MS },
            { name: "mcpList", payload: { identifier: "internal:googlesearch" }, timeoutMs: TAB_MCP_TIMEOUT_MS },
        ]);
        expect(set.routes.get("fs_read")).toMatchObject({ kind: "tab", identifier: "internal:fs" });

        expect(await tools.call(set, "plugin_read", { path: "/" }, ctx)).toEqual([{ type: "text", text: "content" }]);
        expect(fake.log.callbacks.at(-1)).toEqual({
            name: "mcpTool",
            payload: { identifier: "plugin:p", tool: "plugin_read", args: { path: "/" } },
            timeoutMs: TAB_MCP_TIMEOUT_MS,
        });
        toolOutcome = { ok: false, error: "the hook threw" };
        expect(await tools.call(set, "fs_read", {}, ctx)).toEqual([
            { type: "text", text: "Tool call failed with error: the hook threw" },
        ]);
        toolOutcome = { ok: true, value: { not: "content" } };
        expect((await tools.call(set, "fs_read", {}, ctx))[0]).toMatchObject({
            text: expect.stringContaining("not tool content"),
        });

        vi.useFakeTimers();
        attached = false;
        const noTab = tools.call(set, "fs_read", {}, ctx);
        await vi.advanceTimersByTimeAsync(TAB_ATTACH_GRACE_MS + 200);
        expect(await noTab).toEqual([
            { type: "text", text: "Tool call failed with error: The owner's tab is not connected" },
        ]);
        vi.useRealTimers();
        attached = true;

        toolOutcome = new Error("The mcpTool callback failed (barrier): stale");
        await expect(tools.call(set, "fs_read", {}, ctx)).rejects.toThrow("barrier");
        expect(fake.fatal()?.message).toContain("barrier");

        // A tab's list that fails or is too large fails the build.
        const failing = createJobTools({
            job: fakeJob(),
            scope: fakeScope(["internal:fs"]),
            state: createJobToolState(),
            registry,
            store,
            kinds,
            services: fakeServices({ callbacks: () => ({ ok: false, error: "picker dismissed" }) }).services,
        });
        await expect(failing.list(ctxOf())).rejects.toThrow("MCP internal:fs: picker dismissed");
        const huge = createJobTools({
            job: fakeJob(),
            scope: fakeScope(["internal:fs"]),
            state: createJobToolState(),
            registry,
            store,
            kinds,
            services: fakeServices({
                callbacks: () => ({
                    ok: true,
                    value: Array.from({ length: MAX_TOOL_LIST_TOOLS + 1 }, (_, i) => tool(`t${i}`)),
                }),
            }).services,
        });
        await expect(huge.list(ctxOf())).rejects.toThrow("too large");
        registry.dispose();
    });

    it("charges the job's budget for every attempt across the tool sets of its runs", () => {
        const state = createJobToolState();
        const { registry, store } = registryOver(() => accepted());
        const first = createJobTools({
            job: fakeJob(),
            scope: fakeScope([]),
            state,
            registry,
            store,
            kinds,
            services: fakeServices().services,
        });
        const second = createJobTools({
            job: fakeJob(),
            scope: fakeScope([]),
            state,
            registry,
            store,
            kinds,
            services: fakeServices().services,
        });
        for (let i = 0; i < MAX_JOB_TOOL_CALLS; i++) {
            expect(i % 2 === 0 ? first.charge() : second.charge()).toBe(true);
        }
        expect(first.charge()).toBe(false);
        expect(second.charge()).toBe(false);
        expect(state.attempts).toBe(MAX_JOB_TOOL_CALLS + 2);
        registry.dispose();
    });

    it("runs a login through the job: the page is an openURL notice, the code an alertInput question the client's end withdraws, the record written with the job's write", async () => {
        const store = memoryStore();
        const refreshKind = kind(RESOURCE_KIND.authRefreshes);
        const fake = fakeServices({ code: "the-code" });
        const { registry, server } = registryOver((call, index) => {
            if (call.url === "http://mcp.test/.well-known/oauth-authorization-server") {
                return json({
                    authorization_endpoint: "http://mcp.test/authorize",
                    token_endpoint: "http://mcp.test/token",
                    registration_endpoint: "http://mcp.test/register",
                });
            }
            if (call.url === "http://mcp.test/register") {
                return json({ client_id: "cid", client_secret: "csec" }, 201);
            }
            if (call.url === "https://account.sionyw.com/oauthhelper/api") {
                const notice = fake.log.notices.findLast((item) => item.kind === "openURL");
                const state =
                    notice && "url" in notice.payload
                        ? new URL(String(notice.payload.url)).searchParams.get("state")
                        : null;
                return json({ success: true, payload: { code: "server-code", state } });
            }
            if (call.url === "http://mcp.test/token") {
                return json({ access_token: "logged-in", refresh_token: "rt-new" });
            }
            return call.headers.authorization === "Bearer logged-in"
                ? streamable()(call, index)
                : json({ error: "unauthorized" }, 401);
        }, store);
        const job = fakeJob({ write: (build) => store.applyChanges(build() as never, { epoch: store.epoch() }) });
        const tools = createJobTools({
            job,
            scope: fakeScope(["http://mcp.test/mcp"]),
            state: createJobToolState(),
            registry,
            store,
            kinds,
            services: fake.services,
        });
        const set = await tools.list(ctxOf());
        expect(set.descriptors.map((d) => d.name)).toEqual(["echo"]);
        expect(fake.log.notices).toEqual([
            {
                kind: "openURL",
                payload: { url: expect.stringMatching(/^http:\/\/mcp\.test\/authorize\?client_id=cid/) },
            },
        ]);
        expect(fake.log.questions).toHaveLength(1);
        expect(fake.log.questions[0].question).toEqual({
            kind: "alertInput",
            payload: { message: "Input Authorization Code" },
        });
        expect(fake.log.questions[0].signal).toBeInstanceOf(AbortSignal);
        expect(fake.log.questions[0].signal!.aborted).toBe(false);
        expect(server.calls.find((call) => call.url === "https://account.sionyw.com/oauthhelper/api")!.rpc).toEqual({
            code: "the-code",
        });
        expect(store.get(refreshKind, SINGLETON_RESOURCE_ID)!.data).toEqual([
            {
                url: "http://mcp.test/mcp",
                clientId: "cid",
                clientSecret: "csec",
                refreshToken: "rt-new",
                tokenUrl: "http://mcp.test/token",
            },
        ]);
        // The client's end withdraws the question's signal.
        registry.dispose();
        expect(fake.log.questions[0].signal!.aborted).toBe(true);
        store.close();
    });

    it("stores a rotated refresh token with the job's write, keeping the client data, and a recreated client refreshes with it and stores the next", async () => {
        const store = memoryStore();
        const refreshKind = kind(RESOURCE_KIND.authRefreshes);
        const row = store.get(refreshKind, SINGLETON_RESOURCE_ID)!;
        const other = { url: "http://other.test/mcp", refreshToken: "keep", tokenUrl: "http://other.test/token" };
        store.applyChanges({
            ops: [
                {
                    kind: refreshKind,
                    id: SINGLETON_RESOURCE_ID,
                    baseRevision: row.revision,
                    data: [
                        {
                            url: "http://mcp.test/mcp",
                            clientId: "c1",
                            clientSecret: "s1",
                            refreshToken: "r1",
                            tokenUrl: "http://mcp.test/token",
                        },
                        other,
                    ],
                },
            ],
        });
        // A token endpoint that rotates: each grant spends its token and issues the next.
        const auth = { current: "r1", issued: 0, valid: null as string | null, grants: [] as Record<string, string>[] };
        const handler: Handler = (call, index) => {
            if (call.url === "http://mcp.test/token") {
                const form = Object.fromEntries(new URLSearchParams(call.raw));
                auth.grants.push(form);
                if (form.refresh_token !== auth.current) {
                    return json({ error: "invalid_grant" }, 400);
                }
                auth.issued++;
                auth.valid = `a${auth.issued}`;
                auth.current = `r${auth.issued + 1}`;
                return json({ access_token: auth.valid, refresh_token: auth.current });
            }
            if (call.url.startsWith("http://mcp.test/.well-known/")) {
                throw new Error("no full login in this test");
            }
            return auth.valid && call.headers.authorization === `Bearer ${auth.valid}`
                ? streamable()(call, index)
                : json({ error: "unauthorized" }, 401);
        };
        const listOnce = async () => {
            const { registry } = registryOver(handler, store);
            const tools = createJobTools({
                job: fakeJob({ write: (build) => store.applyChanges(build() as never, { epoch: store.epoch() }) }),
                scope: fakeScope(["http://mcp.test/mcp"]),
                state: createJobToolState(),
                registry,
                store,
                kinds,
                services: fakeServices().services,
            });
            const set = await tools.list(ctxOf());
            registry.dispose();
            return set.descriptors.map((d) => d.name);
        };
        const stored = () => store.get(refreshKind, SINGLETON_RESOURCE_ID)!.data;

        expect(await listOnce()).toEqual(["echo"]);
        expect(auth.grants).toEqual([
            { grant_type: "refresh_token", refresh_token: "r1", client_id: "c1", client_secret: "s1" },
        ]);
        expect(stored()).toEqual([
            {
                url: "http://mcp.test/mcp",
                clientId: "c1",
                clientSecret: "s1",
                refreshToken: "r2",
                tokenUrl: "http://mcp.test/token",
            },
            other,
        ]);

        // A new registry (a restart: a new client, no access token) reads the stored record.
        auth.valid = null;
        expect(await listOnce()).toEqual(["echo"]);
        expect(auth.grants.map((grant) => grant.refresh_token)).toEqual(["r1", "r2"]);
        expect(auth.grants[1]).toMatchObject({ client_id: "c1", client_secret: "s1" });
        expect(stored()).toEqual([
            {
                url: "http://mcp.test/mcp",
                clientId: "c1",
                clientSecret: "s1",
                refreshToken: "r3",
                tokenUrl: "http://mcp.test/token",
            },
            other,
        ]);
        store.close();
    });
});

describe("internal:dice on the server", () => {
    it("rolls as the tab's adapter does, with the server's bounds on the notation and the dice", async () => {
        expect(rollDice("2d6+3", () => 0.999)).toEqual({ total: 15, details: "2d6+3: [6, 6] +3 = 15" });
        expect(rollDice("d20", () => 0)).toEqual({ total: 1, details: "1d20: [1] = 1" });
        expect(rollDice("1d4-1 and 2d2", () => 0.5)).toEqual({
            total: 6,
            details: "1d4-1: [3] -1 = 2; 2d2: [2, 2] = 4",
        });
        expect(rollDice("no dice here")).toEqual({ total: 0, details: "" });
        expect(() => rollDice(`${"1".repeat(MAX_DICE_NOTATION_CHARS)}d6`)).toThrow(
            `longer than ${MAX_DICE_NOTATION_CHARS}`,
        );
        expect(() => rollDice(`${MAX_DICE_PER_CALL + 1}d6`)).toThrow(`more than ${MAX_DICE_PER_CALL} dice`);
        // The dice of every term count together (`+500` is a modifier; a space separates terms).
        expect(rollDice("600d6+500 1d4", () => 0).total).toBe(1101);
        expect(() => rollDice("600d6 500d4")).toThrow(`more than ${MAX_DICE_PER_CALL} dice`);
        expect(rollDice(`${MAX_DICE_PER_CALL}d1`).total).toBe(MAX_DICE_PER_CALL);
        expect(await callDiceTool("rollDice", { notation: "1d1" })).toEqual([
            { type: "text", text: "Rolled 1d1: 1 (Details: 1d1: [1] = 1)" },
        ]);
        // No notation: the tab answers the same text for an undefined notation.
        expect(await callDiceTool("rollDice", {})).toEqual([{ type: "text", text: "Rolled undefined: 0 (Details: )" }]);
        await expect(callDiceTool("other", {})).rejects.toThrow("Unknown tool: other");
    });
});

describe("a question with a withdrawing signal (the channel hub)", () => {
    function link() {
        const sent: Record<string, unknown>[] = [];
        const hub = createChannelHub();
        const opened = hub.open({
            jobId: "j",
            clientId: "tab",
            epoch: "e",
            targets: { chatRef: { chaId: "c", chatId: "k" }, presetId: "p", modelPresetId: "m", personaId: "u" },
            hooks: NO_GENERATION_HOOKS,
            send: (event) => {
                sent.push(event as unknown as Record<string, unknown>);
                return true;
            },
            hydrate: () => [],
            ownerAttached: () => true,
        });
        return { ...opened, sent };
    }

    it("withdraws a dispatched question with one cancel frame, ignores its late answer, and leaves the lane free for the next", async () => {
        const { channel, handleMessage, sent, close } = link();
        const controller = new AbortController();
        const asked = channel.ask({ kind: "alertInput", payload: { message: "code" } }, { signal: controller.signal });
        expect(getEventListeners(controller.signal, "abort")).toHaveLength(1);
        const id = sent.find((event) => event.type === "question")!.id as string;
        controller.abort();
        expect(await asked).toEqual({ outcome: "aborted", error: "The request ended" });
        expect(sent.filter((event) => event.type === "cancel")).toEqual([{ type: "cancel", epoch: "e", id }]);
        expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
        handleMessage({ type: "answer", id, outcome: "answered", value: "late" });
        const next = channel.ask({ kind: "alertInput", payload: { message: "next" } });
        const nextId = sent.filter((event) => event.type === "question").at(-1)!.id as string;
        expect(nextId).not.toBe(id);
        handleMessage({ type: "answer", id: nextId, outcome: "answered", value: "ok" });
        expect(await next).toEqual({ outcome: "answered", value: "ok" });
        close("done");
    });

    it("withdraws a queued question without a cancel frame, and an already-aborted signal settles at once without a frame", async () => {
        const { channel, handleMessage, sent, close } = link();
        const first = channel.ask({ kind: "alertInput", payload: { message: "first" } });
        const controller = new AbortController();
        const queued = channel.ask(
            { kind: "alertInput", payload: { message: "queued" } },
            { signal: controller.signal },
        );
        expect(sent.filter((event) => event.type === "question")).toHaveLength(1);
        controller.abort();
        expect(await queued).toEqual({ outcome: "aborted", error: "The request ended" });
        expect(sent.filter((event) => event.type === "cancel")).toEqual([]);
        const done = new AbortController();
        done.abort();
        expect(
            await channel.ask({ kind: "alertInput", payload: { message: "never" } }, { signal: done.signal }),
        ).toEqual({
            outcome: "aborted",
            error: "The request ended",
        });
        expect(sent.filter((event) => event.type === "question")).toHaveLength(1);
        const id = sent[0].id as string;
        handleMessage({ type: "answer", id, outcome: "answered", value: "first!" });
        expect(await first).toEqual({ outcome: "answered", value: "first!" });
        close("done");
    });
});

describe("the bindings' ask with a withdrawing signal", () => {
    function setup(outcome: "aborted" | "timedOut" | "disconnected") {
        const store = memoryStore();
        const singleton = (name: string, data: unknown) => {
            const row = store.get(kind(name), SINGLETON_RESOURCE_ID);
            store.applyChanges({
                ops: [{ kind: kind(name), id: SINGLETON_RESOURCE_ID, baseRevision: row?.revision ?? null, data }],
            });
        };
        singleton(RESOURCE_KIND.presets, [{ id: "p", name: "p" }]);
        singleton(RESOURCE_KIND.modelPresets, [{ id: "m", name: "m", aiModel: "gpt-4o" }]);
        singleton(RESOURCE_KIND.personas, [{ id: "u", name: "Uma" }]);
        store.applyChanges({
            ops: [
                {
                    kind: kind(RESOURCE_KIND.characters),
                    id: "c",
                    baseRevision: null,
                    data: { chaId: "c", type: "character", name: "C", firstMessage: "hello" },
                },
            ] as never,
            chats: [
                {
                    characterId: "c",
                    chatId: "k",
                    baseRevision: null,
                    ops: [
                        {
                            op: "create",
                            // The chat's binding: the job scope checks the context's ids against it.
                            chat: {
                                id: "k",
                                name: "K",
                                modelPresetId: "m",
                                promptPresetId: "p",
                                bindedPersona: "u",
                                message: [{ role: "user", data: "hi", chatId: "m1" }],
                            },
                        },
                    ],
                },
            ],
        });
        const context = {
            characterId: "c",
            chatId: "k",
            presetId: "p",
            modelPresetId: "m",
            personaId: "u",
            input: "",
            chatRevision: store.chatRevision("c", "k")!,
        };
        const scope = loadJobScope(store, kinds, context);
        const asked: { signal?: AbortSignal }[] = [];
        const job: RunningJob = {
            id: "job",
            kind: "command",
            context,
            command: { type: "button", data: "" },
            hooks: NO_GENERATION_HOOKS,
            channel: {
                notice() {},
                ask: async (_question, options) => {
                    asked.push({ signal: options?.signal });
                    return { outcome };
                },
                callback: async () => ({ outcome: "refused", refusal: "unregistered", error: "none" }),
            },
            ownerAttached: () => true,
            epoch: store.epoch(),
            signal: new AbortController().signal,
            emit() {},
            emitRecords: () => [],
            write: (build) => store.applyChanges(build() as never, { epoch: store.epoch() }),
            onClientMessage: () => () => {},
        };
        const bindings = createLuaBindings({
            job,
            scope,
            store,
            kinds,
            rootDir: "/nonexistent",
            savePath: "/nonexistent/save",
            llm: {} as never,
            tokens: { count: async () => 1, encode: async () => [] } as never,
            runCharacterId: "c",
            engineCharacterId: "c",
        });
        const ctx: HostContext = {
            access: "lowLevel",
            signal: new AbortController().signal,
            regex: async () => ({ value: false }),
        };
        return { bindings, ctx, asked, store };
    }
    const question: GenerationQuestion = { kind: "alertInput", payload: { message: "Input Authorization Code" } };

    it("raises an ordinary error for a question its own signal withdrew, and a fatal one for a lost or silent owner", async () => {
        const withdrawn = setup("aborted");
        const controller = new AbortController();
        controller.abort();
        await expect(
            withdrawn.bindings.services.ask(question, withdrawn.ctx, { signal: controller.signal }),
        ).rejects.toThrow("The alertInput question ended: aborted");
        expect(withdrawn.asked[0].signal).toBe(controller.signal);
        expect(withdrawn.bindings.fatal()).toBeNull();
        // The same `aborted` outcome without the caller's own withdrawal is the job's failure.
        await expect(
            withdrawn.bindings.services.ask(question, withdrawn.ctx, { signal: new AbortController().signal }),
        ).rejects.toBeInstanceOf(LuaJobFatalError);
        expect(withdrawn.bindings.fatal()).toBeInstanceOf(LuaJobFatalError);
        withdrawn.store.close();

        for (const outcome of ["timedOut", "disconnected"] as const) {
            const lost = setup(outcome);
            const signal = new AbortController();
            signal.abort();
            await expect(
                lost.bindings.services.ask(question, lost.ctx, { signal: signal.signal }),
            ).rejects.toBeInstanceOf(LuaJobFatalError);
            expect(lost.bindings.fatal()?.message).toContain(outcome);
            lost.store.close();
        }
    });
});
