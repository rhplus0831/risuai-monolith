import { describe, expect, it, vi } from "vitest";
import type { ResourceReadRefsResult } from "../../../shared/resources.ts";
import {
    EPOCH,
    callback,
    cancel,
    channel,
    deferred,
    drainReports,
    failed,
    hookContext,
    hooks,
    jsonResponse,
    pump,
    question,
    rev,
    send,
    setupJobChannelTests,
    stores,
    targets,
    transport,
    tx,
} from "./tests/jobChannelHarness";

// Callback dispatch with controlled persistence. jobChannelBarrier.test.ts exercises the barrier over the real stores.

const mocks = await vi.hoisted(async () => {
    const { createJobChannelMocks } = await import("./tests/jobChannelMocks");
    return createJobChannelMocks(vi);
});
const { deps } = mocks;

vi.mock("../storage/resourceSync.svelte", mocks.resourceSync);
vi.mock("../storage/chatStore.svelte", mocks.chatStore);
vi.mock("../stores.svelte", mocks.stores);
vi.mock("../storage/serverAuth", mocks.serverAuth);
vi.mock("../storage/resourceClient", mocks.resourceClient);
vi.mock("../plugins/apiV3/pluginContext", mocks.pluginContext);
vi.mock("../process/mcp/pluginmcp", mocks.pluginMcp);
vi.mock("../process/modules", async () => (await import("../tests/moduleParserMocks")).createModulesMock());
vi.mock("../plugins/plugins.svelte", mocks.plugins);
vi.mock("../util", mocks.util);
vi.mock("../storage/database.svelte", mocks.database);
vi.mock("../process/tts", mocks.tts);
vi.mock("./pushNotifications", mocks.pushNotifications);
vi.mock("../translator/storedTranslation.svelte", mocks.storedTranslation);
vi.mock("../process/stableDiff", mocks.stableDiff);
vi.mock("../process/files/inlays", mocks.inlays);
vi.mock("../model/modellist", mocks.modelList);

setupJobChannelTests(deps);

describe("callbacks", () => {
    it("routes replacers, edits and output listeners by job, including the late replay while its chat instance lives", async () => {
        const { createPluginHookSets, recordHookOwner, setJobHookBindings } = await import("../plugins/pluginHooks");
        const owner = {};
        const visited: string[] = [];
        let firstAlive = true;
        for (const name of ["main", "first", "second"]) {
            const registry = name === "main" ? hooks : createPluginHookSets();
            registry.replacerbeforeRequest.add((messages) => {
                visited.push(name + " replacer");
                return [...messages, { role: "user", content: name }];
            });
            registry.editoutput.add((text) => {
                visited.push(name + " edit");
                return text + " " + name;
            });
            registry.chatOutput.add(({ chat }) => {
                visited.push(name + " output " + chat.id);
            });
            if (name === "main") {
                for (const hook of [...registry.editoutput, ...registry.replacerbeforeRequest, ...registry.chatOutput])
                    recordHookOwner(hook, owner);
            } else {
                setJobHookBindings(
                    name,
                    new Map([[owner, { hooks: registry, alive: () => name !== "first" || firstAlive }]]),
                );
            }
        }
        deps.chats.c.chats.push({ id: "other", message: [{ chatId: "m1" }] });
        const output = { name: "chatOutput", payload: { messageId: "m1", speakerId: "c" } } as const;
        for (const [jobId, chatId, expected] of [
            ["second", "other", "second"],
            ["first", "k", "first"],
            ["unbound", "k", "main"],
        ]) {
            const extra = { jobId, targets: { ...targets, chatRef: { chaId: "c", chatId } } };
            const before = visited.length;
            send(callback(jobId + "-replace", "replacerbeforeRequest", { messages: [], model: "gpt" }, extra), jobId);
            await pump();
            send(callback(jobId + "-edit", "editoutput", { text: "reply" }, extra), jobId);
            await pump();
            send(callback(jobId + "-output", output.name, output.payload, extra), jobId);
            await pump();
            expect(tx.answers.slice(-3)).toEqual([
                {
                    type: "answer",
                    id: jobId + "-replace",
                    outcome: "answered",
                    value: [{ role: "user", content: expected }],
                },
                { type: "answer", id: jobId + "-edit", outcome: "answered", value: "reply " + expected },
                { type: "answer", id: jobId + "-output", outcome: "answered", value: true },
            ]);
            expect(visited.slice(before)).toEqual([
                expected + " replacer",
                expected + " edit",
                expected + " output " + chatId,
            ]);
        }
        const terminal = { type: "done" as const, epoch: EPOCH, revision: null, skipped: [output] };
        visited.length = 0;
        await channel.replaySkippedListeners(targets.chatRef, terminal, "first");
        firstAlive = false;
        await channel.replaySkippedListeners(targets.chatRef, terminal, "first");
        expect(visited).toEqual(["first output k", "main output k"]);
    });

    it("runs the hook set in order under the job's targets and the callback as the call context, behind the barrier, flushes its writes in a scope, and answers the JSON result", async () => {
        const seen: string[] = [];
        hooks.editoutput.add(async (text) => {
            seen.push(`a:${text}`);
            // The callback runs uncancelled: a request its context names runs on the job's targets.
            expect(channel.liveChannelCallTargets({ jobId: "J", callbackId: "cb" })).toEqual(targets);
            expect(channel.liveChannelCallTargets({ jobId: "other", callbackId: "cb" })).toBeNull();
            return null;
        });
        hooks.editoutput.add((text) => {
            seen.push(`b:${text}`);
            return text.toUpperCase();
        });
        deps.heldChat.mockReturnValue(rev(2, 1));
        send(
            callback(
                "cb",
                "editoutput",
                { text: "hi" },
                { revisions: [{ kind: "chats", id: "k", characterId: "c", revision: rev(2, 1) }] },
            ),
        );
        await pump();
        expect(seen).toEqual(["a:hi", "b:hi"]);
        expect(deps.contexts).toEqual([hookContext("cb"), hookContext("cb")]);
        expect(deps.flush.mock.calls).toEqual([[undefined], [{ scope: { resource: 7, chat: 3 } }]]);
        expect(tx.answers).toEqual([{ type: "answer", id: "cb", outcome: "answered", value: "HI" }]);
        expect(channel.liveChannelCallTargets({ jobId: "J", callbackId: "cb" })).toBeNull();
        expect(deps.applyHydration).not.toHaveBeenCalled();
        // An uncancelled callback that completed holds no lane on the server: nothing to report.
        expect(drainReports()).toEqual([]);
    });

    it("fails the barrier before any hook runs: a rejected or discarding pre-flush, a record not held at the receipt's revision, another epoch; a remembered hydration is applied again first", async () => {
        const hook = vi.fn(() => "x");
        hooks.editoutput.add(hook);
        deps.flush.mockRejectedValueOnce(new Error("quarantined"));
        send(callback("f1"));
        await pump();
        expect(tx.answers[0]).toEqual(failed("barrier", /Local changes could not be saved: quarantined/));
        deps.flush.mockResolvedValueOnce({ discarded: ["characters/c"], refused: [] });
        send(callback("f2"));
        await pump();
        expect(tx.answers[1]).toEqual(
            failed("barrier", /discarded local changes before the callback/, ["characters/c"]),
        );
        const receipt = { kind: "chats", id: "k", characterId: "c", revision: rev(1, 5) };
        send(callback("f3", "editoutput", { text: "t" }, { revisions: [receipt] }));
        await pump();
        expect(tx.answers[2]).toEqual(failed("barrier", /chats record k the job changed is not applied/));
        send(
            callback(
                "f4",
                "editoutput",
                { text: "t" },
                { revisions: [{ ...receipt, revision: rev(1, 1, "22222222-2222-4333-8444-555555555555") }] },
            ),
        );
        await pump();
        expect(tx.answers[3]).toEqual(failed("barrier", /not applied/));
        expect(hook).not.toHaveBeenCalled();
        expect(deps.applyHydration).not.toHaveBeenCalled();
        // The newest hydration remembered for the callback's job is applied again once local work settled.
        const record = { kind: "chats", id: "k", characterId: "c", revision: rev(1, 5), data: {} };
        channel.rememberHydration("J", { ...record, revision: rev(1, 4) });
        channel.rememberHydration("J", record);
        channel.rememberHydration("J", { ...record, revision: rev(1, 3) });
        deps.applyHydration.mockImplementation(() => {
            deps.heldChat.mockReturnValue(rev(1, 5));
            return true;
        });
        send(callback("f5", "editoutput", { text: "t" }, { revisions: [receipt] }));
        await pump();
        expect(deps.applyHydration).toHaveBeenCalledWith(record);
        expect(tx.answers[4]).toEqual({ type: "answer", id: "f5", outcome: "answered", value: "x" });
        expect(hook).toHaveBeenCalledTimes(1);
        // A non-chat record goes through the record accessor, and a newer held revision passes.
        deps.heldRecord.mockReturnValue(rev(9, 1));
        send(
            callback(
                "f6",
                "editoutput",
                { text: "t" },
                { revisions: [{ kind: "characters", id: "c", revision: rev(3, 1) }] },
            ),
        );
        await pump();
        expect(tx.answers[5]).toMatchObject({ outcome: "answered" });
        expect(deps.heldRecord).toHaveBeenCalledWith("characters", "c");
    });

    it("fails the barrier if an earlier receipt disappears during a later chat read", async () => {
        const resourceClient = await import("../storage/resourceClient");
        const chatStore = await import("../storage/chatStore.svelte");
        const chatRead = deferred<ResourceReadRefsResult>();
        const entered = deferred();
        vi.spyOn(resourceClient, "getResourceEpoch").mockReturnValue(EPOCH);
        vi.mocked(resourceClient.readRefs).mockImplementationOnce(() => {
            entered.resolve();
            return chatRead.promise;
        });
        vi.mocked(chatStore.prepareChatHydrationRefresh).mockReturnValueOnce(() => true);
        const revision = rev(1, 2);
        deps.heldRecord.mockReturnValue(revision);
        deps.applyHydration.mockImplementation(() => {
            deps.heldChat.mockReturnValue(revision);
            return true;
        });
        const chat = { characterId: "c", id: "k", revision };
        channel.rememberJobStreaming("J", { ...chat, streaming: [] });
        const hook = vi.fn(() => "changed");
        hooks.editoutput.add(hook);
        send(
            callback(
                "cb",
                "editoutput",
                { text: "hi" },
                {
                    revisions: [
                        { kind: "characters", id: "c", revision },
                        { kind: "chats", ...chat },
                    ],
                },
            ),
        );

        await entered.promise;
        deps.heldRecord.mockReturnValue(null);
        chatRead.resolve({
            epoch: EPOCH,
            items: [],
            chats: [{ ...chat, trashedAt: null, data: { name: "Story", note: "", message: [], localLore: [] } }],
        });
        await pump();
        expect(tx.answers).toEqual([failed("barrier", /no longer applied/)]);
        expect(hook).not.toHaveBeenCalled();
    });

    it("applies only the callback's own job's remembered hydrations at its barrier, and drops a job's copies at its end", async () => {
        const hook = vi.fn(() => "x");
        hooks.editoutput.add(hook);
        const receipt = { kind: "chats", id: "k", characterId: "c", revision: rev(1, 5) };
        const record = { ...receipt, data: {} };
        deps.applyHydration.mockImplementation(() => {
            deps.heldChat.mockReturnValue(rev(1, 5));
            return true;
        });
        // Job K's copy is not job J's: J's barrier fails without applying it.
        channel.rememberHydration("K", record);
        send(callback("i1", "editoutput", { text: "t" }, { revisions: [receipt] }));
        await pump();
        expect(tx.answers[0]).toEqual(failed("barrier", /chats record k the job changed is not applied/));
        // K ended: its copy is dropped, so a later barrier of K (a callback under the same id) applies nothing.
        channel.endJobChannel("K");
        send(callback("i2", "editoutput", { text: "t" }, { jobId: "K", revisions: [receipt] }), "K");
        await pump();
        expect(tx.answers[1]).toEqual(failed("barrier", /not applied/));
        expect(deps.applyHydration).not.toHaveBeenCalled();
        expect(hook).not.toHaveBeenCalled();
        // Remembered again for K, its barrier applies it and the hook runs.
        channel.rememberHydration("K", record);
        send(callback("i3", "editoutput", { text: "t" }, { jobId: "K", revisions: [receipt] }), "K");
        await pump();
        expect(deps.applyHydration).toHaveBeenCalledWith(record);
        expect(tx.answers[2]).toEqual({ type: "answer", id: "i3", outcome: "answered", value: "x" });
        expect(hook).toHaveBeenCalledTimes(1);
    });

    it("settles the hook's writes even when it threw: a discard or a rejected flush is a barrier failure, else the throw is a hook failure with its text", async () => {
        let behavior: () => unknown = () => "ok";
        hooks.editoutput.add(() => behavior() as string);
        behavior = () => {
            throw new Error("bad hook");
        };
        send(callback("h1"));
        await pump();
        expect(tx.answers[0]).toEqual(failed("hook", "bad hook"));
        expect(deps.flush).toHaveBeenCalledTimes(2);
        behavior = () => {
            throw 0;
        };
        send(callback("h2"));
        await pump();
        expect(tx.answers[1]).toEqual(failed("hook", "0"));
        behavior = () => {
            throw undefined;
        };
        send(callback("h3"));
        await pump();
        expect(tx.answers[2]).toEqual(failed("hook", "undefined"));
        behavior = () => "fine";
        deps.flush
            .mockResolvedValueOnce({ discarded: [], refused: [] })
            .mockResolvedValueOnce({ discarded: ["chats/c/k"], refused: [] });
        send(callback("h4"));
        await pump();
        expect(tx.answers[3]).toEqual(failed("barrier", /discarded changes the callback made/, ["chats/c/k"]));
        behavior = () => {
            throw new Error("thrown, but the barrier wins");
        };
        deps.flush.mockResolvedValueOnce({ discarded: [], refused: [] }).mockRejectedValueOnce(new Error("halted"));
        send(callback("h5"));
        await pump();
        expect(tx.answers[4]).toEqual(failed("barrier", /could not be saved: halted/));
    });

    it("answers a protocol failure for a result that cannot cross the wire, and round-trips an ordinary one", async () => {
        // An after-request replacer's result is sent as is (an edit hook's null keeps the text).
        let result: unknown;
        hooks.replacerafterRequest.add(() => result as string);
        const cases: [unknown, RegExp][] = [
            [undefined, /returned no JSON value/],
            [() => 1, /returned no JSON value/],
            [10n, /not JSON/],
        ];
        const cyclic: Record<string, unknown> = {};
        cyclic.self = cyclic;
        cases.push([cyclic, /not JSON/]);
        const payload = { text: "t", model: "m" };
        for (const [index, [value, message]] of cases.entries()) {
            result = value;
            send(callback(`r${index}`, "replacerafterRequest", payload));
            await pump();
            expect(tx.answers[index]).toEqual(failed("protocol", message));
        }
        result = { text: "ok", nested: [1, { deep: true }], gone: undefined };
        send(callback("ok", "replacerafterRequest", payload));
        await pump();
        expect(tx.answers[4]).toEqual({
            type: "answer",
            id: "ok",
            outcome: "answered",
            value: { text: "ok", nested: [1, { deep: true }] },
        });
    });

    it("refuses an unavailable hook set and a provider that is not loaded, answers chatOutput true with no listener; replacers stop at the first throw, interceptors continue per entry without the hook context", async () => {
        for (const event of [
            callback("u1", "editoutput"),
            callback("u2", "mcpTool", { identifier: "plugin:x", tool: "t", args: {} }),
            callback("u3", "chatOutput", { messageId: "m1", speakerId: "c" }),
            callback("u4", "provider", { name: "p", argument: {} }),
        ]) {
            send(event);
            await pump();
        }
        expect(tx.answers[0]).toEqual(failed("protocol", "The editoutput hook is not registered any more"));
        expect(tx.answers[1]).toEqual(failed("protocol", "The mcpTool hook is not registered any more"));
        // `chatOutput` runs the registered listeners in order; with none it answers `true`.
        expect(tx.answers[2]).toEqual({ type: "answer", id: "u3", outcome: "answered", value: true });
        // `provider` runs the registered plugin provider; one that is not loaded fails the callback
        // as a hook failure (the job's request fails), not a protocol one.
        expect(tx.answers[3]).toEqual(failed("hook", "The plugin provider p is not loaded any more"));
        const second = vi.fn((messages: unknown) => messages);
        hooks.replacerbeforeRequest.add(() => {
            throw new Error("first replacer");
        });
        hooks.replacerbeforeRequest.add(second as never);
        send(callback("rep", "replacerbeforeRequest", { messages: [{ role: "user", content: "m" }], model: "gpt" }));
        await pump();
        expect(tx.answers[4]).toEqual(failed("hook", "first replacer"));
        expect(second).not.toHaveBeenCalled();
        hooks.replacerafterRequest.add(async (text, model) => `${text}/${model}`);
        send(callback("after", "replacerafterRequest", { text: "out", model: "gpt" }));
        await pump();
        expect(tx.answers[5]).toMatchObject({ outcome: "answered", value: "out/gpt" });
        deps.contexts.length = 0;
        stores.bodyIntercepterStore.push(
            {
                id: "throws",
                callback: async () => {
                    throw new Error("interceptor");
                },
            },
            { id: "empty", callback: async () => null },
            { id: "adds", callback: async (body: unknown, type: string) => ({ ...(body as object), type }) },
        );
        send(callback("int", "bodyIntercepter", { body: { a: 1 }, type: "openai" }));
        await pump();
        expect(tx.answers[6]).toMatchObject({ outcome: "answered", value: { a: 1, type: "openai" } });
        expect(deps.contexts).toEqual([]);
        deps.mcps.set("plugin:x", {
            callTool: async (tool, args) => [{ type: "text", text: `${tool}:${JSON.stringify(args)}` }],
        });
        send(callback("mcp", "mcpTool", { identifier: "plugin:x", tool: "sum", args: { n: 2 } }));
        await pump();
        expect(tx.answers[7]).toMatchObject({ outcome: "answered", value: [{ type: "text", text: 'sum:{"n":2}' }] });
        expect(deps.contexts).toEqual([]);
    });

    it("passes a callback signal and captured plugin context to listings and aborts a pending call before draining its lane", async () => {
        const listed = vi.fn<typeof import("../process/mcp/internalmcp").MCPClientLike.prototype.getToolList>(
            async () => [{ name: "sum", description: "Sum", inputSchema: { type: "object" } }],
        );
        const pending = deferred<import("../process/mcp/mcplib").RPCToolCallContent[]>();
        let signal: AbortSignal | undefined;
        const called = vi.fn<typeof import("../process/mcp/internalmcp").MCPClientLike.prototype.callTool>(
            async (_tool, _args, _context, caller) => {
                signal = caller;
                return pending.promise;
            },
        );
        deps.mcps.set("plugin:cancel", { getToolList: listed, callTool: called });
        send(callback("listing", "mcpList", { identifier: "plugin:cancel" }));
        await pump();
        expect(listed).toHaveBeenCalledWith(hookContext("listing"), expect.any(AbortSignal));
        expect(listed.mock.calls[0][1]?.aborted).toBe(false);
        expect(tx.answers[0]).toMatchObject({
            id: "listing",
            outcome: "answered",
            value: [{ name: "sum", description: "Sum", inputSchema: { type: "object" } }],
        });
        send(callback("tool", "mcpTool", { identifier: "plugin:cancel", tool: "sum", args: { n: 2 } }));
        await pump();
        expect(called).toHaveBeenCalledWith("sum", { n: 2 }, hookContext("tool"), expect.any(AbortSignal));
        expect(signal?.aborted).toBe(false);
        send(cancel("tool"));
        await pump();
        expect(signal?.aborted).toBe(true);
        expect(drainReports()).toEqual([]);
        pending.resolve([{ type: "text", text: "late" }]);
        await pump();
        expect(tx.answers.map((answer) => answer.id)).toEqual(["listing"]);
        expect(drainReports()).toEqual([["J", "tool"]]);
        send(callback("after", "mcpList", { identifier: "plugin:cancel" }));
        await pump();
        expect(tx.answers[1]).toMatchObject({ id: "after", outcome: "answered" });
    });

    it("passes the same callback signal to tab-client readiness, listing, and calls and aborts it when the job ends", async () => {
        const registry = await import("../process/mcp/mcp");
        const { MCPClientLike } = await import("../process/mcp/internalmcp");
        const client = new MCPClientLike("internal:fs");
        const ready = vi.spyOn(registry, "readyTabClient").mockResolvedValue(client);
        const listed = vi
            .spyOn(client, "getToolList")
            .mockResolvedValue([{ name: "read", description: "Read", inputSchema: { type: "object" } }]);
        const pending = deferred<import("../process/mcp/mcplib").RPCToolCallContent[]>();
        const called = vi.spyOn(client, "callTool").mockReturnValue(pending.promise);
        send(callback("tab-list", "mcpList", { identifier: "internal:fs" }));
        await pump();
        const listSignal = ready.mock.calls[0][1];
        expect(listSignal).toBeInstanceOf(AbortSignal);
        expect(listed).toHaveBeenCalledWith(undefined, listSignal);
        send(callback("tab-call", "mcpTool", { identifier: "internal:fs", tool: "read", args: {} }));
        await pump();
        const callSignal = ready.mock.calls[1][1];
        expect(callSignal).toBeInstanceOf(AbortSignal);
        expect(called).toHaveBeenCalledWith("read", {}, undefined, callSignal);
        channel.endJobChannel("J");
        expect(callSignal?.aborted).toBe(true);
        pending.resolve([{ type: "text", text: "late" }]);
        await pump();
        expect(tx.answers.map((answer) => answer.id)).toEqual(["tab-list"]);
        expect(drainReports()).toEqual([["J", "tab-call"]]);
    });

    it("starts nothing after a cancel: not a tool behind a pending pre-flush, not the next hook of a set; the result is kept but not sent", async () => {
        const flushing = deferred<{ discarded: string[]; refused: string[] }>();
        deps.flush.mockReturnValueOnce(flushing.promise);
        const tool = vi.fn(async () => []);
        deps.mcps.set("plugin:x", { callTool: tool });
        send(callback("m", "mcpTool", { identifier: "plugin:x", tool: "t", args: {} }));
        send(cancel("m"));
        await pump();
        expect(tool).not.toHaveBeenCalled();
        expect(tx.answers).toEqual([]);
        // Between two hooks: the first one is running when the cancel arrives.
        const running = deferred<string>();
        const second = vi.fn((text: string) => text);
        hooks.editoutput.add(() => running.promise);
        hooks.editoutput.add(second);
        send(callback("e"));
        await pump();
        send(cancel("e"));
        running.resolve("done");
        await pump();
        expect(second).not.toHaveBeenCalled();
        expect(tx.answers).toEqual([]);
        // Both pre-flushes ran, but only the hook that started flushed its mutation scope.
        expect(deps.flush.mock.calls).toEqual([[undefined], [undefined], [{ scope: { resource: 7, chat: 3 } }]]);
        flushing.resolve({ discarded: [], refused: [] });
        // The lane is free again: both hooks run for the next callback (the first resolves at once now).
        send(callback("next"));
        await pump();
        expect(second).toHaveBeenCalledTimes(1);
        expect(tx.answers).toEqual([{ type: "answer", id: "next", outcome: "answered", value: "done" }]);
    });

    it("never runs a callback twice: a duplicate while it runs answers once on the newest transport, a completed one is answered from the cache, and a replay without state is refused", async () => {
        const running = deferred<string>();
        const hook = vi.fn(() => running.promise);
        hooks.editoutput.add(hook);
        send(callback("cb"));
        await pump();
        const newer = transport();
        send(callback("cb", "editoutput", { text: "t" }, { replay: true }), "J", newer);
        await pump();
        expect(hook).toHaveBeenCalledTimes(1);
        running.resolve("R");
        await pump();
        expect(tx.answers).toEqual([]);
        expect(newer.answers).toEqual([{ type: "answer", id: "cb", outcome: "answered", value: "R" }]);
        send(callback("cb", "editoutput", { text: "t" }, { replay: true }), "J", newer);
        await pump();
        expect(newer.answers).toHaveLength(2);
        expect(hook).toHaveBeenCalledTimes(1);
        send(callback("unknown", "editoutput", { text: "t" }, { replay: true }), "J", newer);
        await pump();
        expect(newer.answers[2]).toEqual(failed("protocol", /may already have run before this page loaded/));
        // Refused once, refused the same way on a later duplicate.
        send(callback("unknown", "editoutput", { text: "t" }, { replay: true }), "J", newer);
        await pump();
        expect(newer.answers[3]).toEqual(newer.answers[2]);
    });

    it("keeps answers for a detached follow and releases only the ended job's answers", async () => {
        const jobs = await import("./generationJobs");
        const prompt = [{ role: "user", content: "hello" }];
        hooks.replacerbeforeRequest.add((messages) => messages);
        stores.bodyIntercepterStore.push({ id: "body", callback: async (body) => body });
        const calls = [
            callback("prompt", "replacerbeforeRequest", { messages: prompt, model: "test" }),
            callback("body", "bodyIntercepter", { body: { messages: prompt }, type: "test" }),
        ];
        const other = { ...calls[0], jobId: "K", id: "other" };
        for (const event of [...calls, other]) {
            jobs.applyGenerationEvent(event.jobId, targets.chatRef, event, tx);
            await pump();
        }
        expect(tx.answers.map((answer) => answer.outcome)).toEqual(["answered", "answered", "answered"]);

        jobs.detachGenerationJob("J");
        for (const event of calls) jobs.applyGenerationEvent("J", targets.chatRef, { ...event, replay: true }, tx);
        await pump();
        expect(tx.answers.slice(3)).toEqual(tx.answers.slice(0, 2));

        jobs.releaseGenerationJob("J");
        for (const event of [...calls, other]) {
            jobs.applyGenerationEvent(event.jobId, targets.chatRef, { ...event, replay: true }, tx);
        }
        await pump();
        expect(tx.answers.slice(5)).toEqual([tx.answers[2]]);
        expect(deps.flush).toHaveBeenCalledTimes(6);
    });

    it("keeps one outstanding callback with one child: a second root and a third level are refused, a child must name the top", async () => {
        const parent = deferred<string>();
        const child = deferred<string>();
        let turn = 0;
        hooks.editoutput.add(() => (turn++ === 0 ? parent.promise : child.promise));
        send(callback("p"));
        await pump();
        send(callback("root2"));
        send(callback("wrong", "editoutput", { text: "t" }, { parentId: "nope" }));
        await pump();
        expect(tx.answers.map((answer) => answer.id)).toEqual(["root2", "wrong"]);
        expect(
            tx.answers.every((answer) => /only inside the outstanding one/.test((answer as { error: string }).error)),
        ).toBe(true);
        // An aux request's callback arrives on the aux job's own socket.
        send(callback("c", "editoutput", { text: "t" }, { parentId: "p", jobId: "aux" }), "aux");
        await pump();
        // Each runs under its own job and callback: a context names one, not "the innermost".
        expect(channel.liveChannelCallTargets({ jobId: "aux", callbackId: "c" })).toEqual(targets);
        expect(channel.liveChannelCallTargets({ jobId: "J", callbackId: "c" })).toBeNull();
        expect(channel.liveChannelCallTargets({ jobId: "J", callbackId: "p" })).toEqual(targets);
        expect(deps.contexts).toEqual([hookContext("p"), hookContext("c", "aux")]);
        send(callback("g", "editoutput", { text: "t" }, { parentId: "c" }));
        await pump();
        expect(tx.answers[2]).toEqual(failed("protocol", /one level deep/));
        child.resolve("C");
        await pump();
        expect(tx.answers[3]).toMatchObject({ id: "c", outcome: "answered", value: "C" });
        expect(channel.liveChannelCallTargets({ jobId: "aux", callbackId: "c" })).toBeNull();
        expect(channel.liveChannelCallTargets({ jobId: "J", callbackId: "p" })).toEqual(targets);
        parent.resolve("P");
        await pump();
        expect(tx.answers[4]).toMatchObject({ id: "p", outcome: "answered", value: "P" });
        expect(channel.liveChannelCallTargets({ jobId: "J", callbackId: "p" })).toBeNull();
    });

    it("holds a replacement child until the cancelled child's hook settles, then runs it under the outstanding root", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
        vi.setSystemTime(0);
        const parent = deferred<string>();
        const cancelled = deferred<string>();
        const replacement = deferred<string>();
        const hook = vi.fn((text: string) =>
            text === "root" ? parent.promise : text === "cancelled" ? cancelled.promise : replacement.promise,
        );
        hooks.editoutput.add(hook);
        send(callback("root", "editoutput", { text: "root" }));
        await pump();
        send(callback("old-child", "editoutput", { text: "cancelled" }, { parentId: "root" }));
        await pump();
        // A live child still excludes siblings and grandchildren.
        send(callback("live-sibling", "editoutput", { text: "refused" }, { parentId: "root" }));
        send(callback("grandchild", "editoutput", { text: "refused" }, { parentId: "old-child" }));
        expect(tx.answers).toEqual([
            expect.objectContaining({ id: "live-sibling", outcome: "failed", failure: "protocol" }),
            expect.objectContaining({ id: "grandchild", outcome: "failed", failure: "protocol" }),
        ]);
        send(cancel("old-child"));
        send(callback("wrong-parent", "editoutput", { text: "refused" }, { parentId: "other-root" }));
        send(callback("replacement", "editoutput", { text: "replacement" }, { parentId: "root" }));
        // Duplicate delivery of a held child must neither refuse nor run it twice.
        send(callback("replacement", "editoutput", { text: "replacement" }, { parentId: "root" }));
        await pump();
        expect(hook.mock.calls.map(([text]) => text)).toEqual(["root", "cancelled"]);
        expect(tx.answers.map(({ id }) => id)).toEqual(["live-sibling", "grandchild", "wrong-parent"]);

        cancelled.resolve("late cancelled answer");
        await pump();
        expect(hook.mock.calls.map(([text]) => text)).toEqual(["root", "cancelled", "replacement"]);
        expect(tx.answers.map(({ id }) => id)).toEqual(["live-sibling", "grandchild", "wrong-parent"]);
        replacement.resolve("replacement answer");
        await pump();
        expect(tx.answers[3]).toMatchObject({ id: "replacement", outcome: "answered", value: "replacement answer" });
        parent.resolve("root answer");
        await pump();
        expect(tx.answers[4]).toMatchObject({ id: "root", outcome: "answered", value: "root answer" });
        expect(drainReports()).toEqual([["J", "old-child"]]);
    });

    it("never starts a held child after its deadline, its cancellation, its parent's cancellation, or its job's end", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
        for (const reason of ["deadline", "child cancelled", "parent cancelled", "job ended"] as const) {
            vi.setSystemTime(0);
            const parent = deferred<string>();
            const cancelled = deferred<string>();
            const hook = vi.fn((text: string) => (text === "root" ? parent.promise : cancelled.promise));
            hooks.editoutput.add(hook);
            const rootId = `root ${reason}`;
            const oldId = `old ${reason}`;
            const heldId = `held ${reason}`;
            const jobId = `aux ${reason}`;
            send(callback(rootId, "editoutput", { text: "root" }));
            await pump();
            send(callback(oldId, "editoutput", { text: "old" }, { parentId: rootId, jobId }), jobId);
            await pump();
            send(cancel(oldId), jobId);
            const held = callback(heldId, "editoutput", { text: "held" }, { parentId: rootId, jobId, deadline: 1_000 });
            send(held, jobId);
            await pump();
            // It is held, not immediately refused; otherwise the never-run check is vacuous.
            expect(tx.answers).toEqual([]);
            expect(hook.mock.calls.map(([text]) => text)).toEqual(["root", "old"]);
            if (reason === "deadline") {
                await vi.advanceTimersByTimeAsync(1_000);
            } else if (reason === "child cancelled") {
                send(cancel(heldId), jobId);
            } else if (reason === "parent cancelled") {
                send(cancel(rootId));
            } else {
                channel.endJobChannel(jobId);
            }
            cancelled.resolve("old answer");
            await pump();
            send(held, jobId);
            await pump();
            expect(hook.mock.calls.map(([text]) => text)).toEqual(["root", "old"]);
            expect(tx.answers).toEqual([]);
            parent.resolve("root answer");
            await pump();
            hooks.editoutput.delete(hook);
            tx.answers.length = 0;
        }
    });

    it("keeps a cancelled callback outstanding until its hook settles (Stop in one chat while its hook runs): no root of another job runs meanwhile, and once the hook settles the tab reports the callback drained, after which that job's next root runs", async () => {
        const { channelCallbacksRunning, generationClientId } = await import("./generationJobs");
        const running = deferred<string>();
        const hook = vi.fn((text: string) => (text === "slow" ? running.promise : text));
        hooks.editoutput.add(hook);
        const a = transport();
        const b = transport();
        send(callback("a1", "editoutput", { text: "slow" }, { jobId: "A" }), "A", a);
        await pump();
        expect(hook).toHaveBeenCalledTimes(1);
        expect(channel.liveChannelCallTargets({ jobId: "A", callbackId: "a1" })).toEqual(targets);
        // Stop in A: the server cancels the callback and the job ends, while A's hook still runs.
        send(cancel("a1"), "A", a);
        channel.endJobChannel("A");
        await pump();
        expect(channelCallbacksRunning()).toBe(true);
        // A request a stale context names is no longer the job's: the chat's binding decides.
        expect(channel.liveChannelCallTargets({ jobId: "A", callbackId: "a1" })).toBeNull();
        expect(drainReports()).toEqual([]);
        // B's root while A's cancelled hook still runs: refused, never run beside it.
        send(callback("b0", "editoutput", { text: "early" }, { jobId: "B" }), "B", b);
        await pump();
        expect(b.answers).toEqual([failed("protocol", /only inside the outstanding one/)]);
        expect(hook).toHaveBeenCalledTimes(1);
        running.resolve("done");
        await pump();
        // The answer stays here (the job ended); the drain report goes out once, over HTTP.
        expect(a.answers).toEqual([]);
        expect(channelCallbacksRunning()).toBe(false);
        expect(drainReports()).toEqual([["A", "a1"]]);
        expect(deps.authFetch.mock.calls[0]).toEqual([
            `/api/generations/A/drained?clientId=${encodeURIComponent(generationClientId())}`,
            {
                method: "POST",
                cache: "no-store",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ callbackId: "a1" }),
            },
        ]);
        // B's next root (the one the server held back) runs now.
        send(callback("b1", "editoutput", { text: "next" }, { jobId: "B" }), "B", b);
        await pump();
        expect(b.answers[1]).toMatchObject({ id: "b1", outcome: "answered", value: "next" });
        expect(hook).toHaveBeenCalledTimes(2);
        expect(drainReports()).toEqual([["A", "a1"]]);
    });

    it("reports a cancelled callback drained at once when it runs no more (answered before the cancel, a refused replay), never for one that completes uncancelled, a question, or an unknown id; a failed report is logged, a 404 is not", async () => {
        hooks.editoutput.add((text) => text);
        send(callback("d1"));
        await pump();
        expect(tx.answers[0]).toMatchObject({ id: "d1", outcome: "answered" });
        expect(drainReports()).toEqual([]);
        // The cancel crossed the answer, or the answer could not leave a closing socket: the server
        // holds the lane for it and waits for this report.
        send(cancel("d1"));
        await pump();
        expect(drainReports()).toEqual([["J", "d1"]]);
        send(callback("r1", "editoutput", { text: "t" }, { replay: true }));
        await pump();
        expect(tx.answers[1]).toEqual(failed("protocol", /may already have run/));
        send(cancel("r1"));
        await pump();
        expect(drainReports()).toEqual([
            ["J", "d1"],
            ["J", "r1"],
        ]);
        send(question("q1"));
        await pump();
        send(cancel("q1"));
        send(cancel("never"));
        send(cancel("d1"));
        await pump();
        // A repeated cancel reports again (the server answers false); a question or an unknown id never.
        expect(drainReports()).toEqual([
            ["J", "d1"],
            ["J", "r1"],
            ["J", "d1"],
        ]);
        const errors = vi.mocked(console.error);
        errors.mockClear();
        deps.authFetch.mockResolvedValueOnce(jsonResponse(404, { error: "Generation not found" }));
        send(callback("d2"));
        await pump();
        send(cancel("d2"));
        await pump();
        expect(drainReports()).toHaveLength(4);
        expect(errors).not.toHaveBeenCalled();
        deps.authFetch.mockResolvedValueOnce(jsonResponse(500, { error: "boom" }));
        send(callback("d3"));
        await pump();
        send(cancel("d3"));
        await pump();
        expect(errors).toHaveBeenCalledTimes(1);
        deps.authFetch.mockRejectedValueOnce(new Error("offline"));
        send(callback("d4"));
        await pump();
        send(cancel("d4"));
        await pump();
        expect(errors).toHaveBeenCalledTimes(2);
        expect(drainReports()).toHaveLength(6);
    });

    it("protects a running parent from cache pressure: after 505 completed children a replay of it is neither refused nor run again", async () => {
        const parent = deferred<string>();
        const hook = vi.fn((text: string) => (text === "parent" ? parent.promise : text));
        hooks.editoutput.add(hook);
        send(callback("p", "editoutput", { text: "parent" }));
        await pump();
        for (let index = 0; index < 505; index += 1) {
            send(callback(`child${index}`, "editoutput", { text: `child${index}` }, { parentId: "p" }));
            await vi.advanceTimersByTimeAsync(1);
        }
        expect(tx.answers).toHaveLength(505);
        send(callback("p", "editoutput", { text: "parent" }, { replay: true }));
        await pump();
        expect(hook).toHaveBeenCalledTimes(506);
        expect(tx.answers).toHaveLength(505);
        parent.resolve("P");
        await pump();
        expect(tx.answers).toHaveLength(506);
        expect(tx.answers[505]).toMatchObject({ id: "p", outcome: "answered", value: "P" });
    });

    it("stops answering for a job that ended while its callback runs", async () => {
        const running = deferred<string>();
        hooks.editoutput.add(() => running.promise);
        send(callback("cb"));
        await pump();
        channel.endJobChannel("J");
        running.resolve("late");
        await pump();
        send({ ...callback("cb"), replay: true });
        expect(tx.answers).toEqual([]);
    });

    it("includes pluginsWithheld only while this device withholds an enabled plugin", async () => {
        const { installFlatDatabase } = await import("../storage/tests/installFlatDatabase");
        const device = await import("../plugins/devicePlugins");
        installFlatDatabase({
            plugins: [
                {
                    name: "notes",
                    enabled: true,
                    version: "3.0",
                    script: "",
                    arguments: {},
                    realArg: {},
                    customLink: [],
                    argMeta: {},
                },
            ],
        });
        const ordinary = {
            replacers: { beforeRequest: false, afterRequest: false },
            scripts: [],
            interceptors: false,
            chatOutput: false,
            providers: [],
            mcpTools: [],
        };
        try {
            expect(await channel.registeredHooks()).toStrictEqual(ordinary);
            await device.setPluginOffHere("notes", true);
            expect(await channel.registeredHooks()).toStrictEqual({ ...ordinary, pluginsWithheld: true });
            await device.loadPluginForNow("notes");
            expect(await channel.registeredHooks()).toStrictEqual(ordinary);
        } finally {
            await device.setPluginOffHere("notes", false);
        }
    });

    it("lists the registered hooks from the live registries with a copy of each provider descriptor", async () => {
        expect(await channel.registeredHooks()).toEqual({
            replacers: { beforeRequest: false, afterRequest: false },
            scripts: [],
            interceptors: false,
            chatOutput: false,
            providers: [],
            mcpTools: [],
        });
        hooks.replacerafterRequest.add((text) => text);
        hooks.editinput.add((text) => text);
        hooks.editdisplay.add((text) => text);
        hooks.chatOutput.add(() => {});
        hooks.providers.set("prov", async () => ({ success: true, content: "" }));
        stores.bodyIntercepterStore.push({ id: "i", callback: async (body) => body });
        deps.mcps.set("plugin:tool", { callTool: async () => [] });
        const listed = await channel.registeredHooks();
        expect(listed).toEqual({
            replacers: { beforeRequest: false, afterRequest: true },
            scripts: ["editinput", "editdisplay"],
            interceptors: true,
            chatOutput: true,
            providers: [{ name: "prov", model: deps.getModelInfo("pluginmodel:::prov") }],
            mcpTools: ["plugin:tool"],
        });
        expect(deps.getModelInfo).toHaveBeenCalledWith("pluginmodel:::prov");
        expect(listed.providers[0].model).not.toBe(deps.getModelInfo.mock.results[0].value);
    });
});
