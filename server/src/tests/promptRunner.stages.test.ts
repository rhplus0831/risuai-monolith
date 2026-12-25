// @vitest-environment node
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { type GenerationTerminalEvent, NO_GENERATION_HOOKS } from "../../../shared/jobs.ts";
import type { ChatGroup } from "../../../shared/chats.ts";
import type { Chat } from "../../../shared/database.ts";
import { extractCardSnapshot } from "../../../shared/characterVersions.ts";
import type { EventFeedFrame } from "../../../shared/events.ts";
import { LLMFormat } from "../../../shared/llm.ts";
import { translationSourceHash } from "../../../shared/translation/hash.ts";
import { storedTranslation } from "../../../shared/translation/messageTranslation.ts";
import { createTokenizers } from "../prompt/tokenizers/index.ts";
import * as tokenCounters from "../prompt/tokens.ts";
import type { triggerscript } from "../../../shared/triggers.ts";
import type { RunningJob } from "../jobs/generationJobs.ts";
import { loadJobScope, scopeHistoryChat } from "../jobs/jobScope.ts";
import { createJobRunState, createRunSetup } from "../jobs/runSetup.ts";
import { setCharacterVersions, waitFor } from "./testSupport.ts";
import {
    REPO_ROOT,
    SLOW,
    deferred,
    cleanupOnce,
    providerState,
    bodies,
    runnerStore,
    runnerTokens,
    runnerStoreOptions,
    rootDir,
    server,
    transformers,
    base,
    epoch,
    signer,
    presetId,
    modelPresetId,
    profileId,
    personaId,
    api,
    single,
    batch,
    patchSection,
    patchProviders,
    patchPreset,
    v,
    ef,
    trig,
    prepareLoreBudgetJob,
    seedCharacter,
    readChat,
    texts,
    job,
    runPromptJob,
    notices,
} from "./promptRunnerHarness.ts";

// A send as a server job end to end (`server/src/prompt/runner.ts`): trigger stage chat copies, tools in requests
// beside the reply, stored trigger command jobs, input trigger grants, automatic translation of a send's messages,
// chat activity without character writes, buffered output hooks, and OOC previews.

it("assembles the pinned v1 prompt, lore, triggers and greeting after a v2 head update, and uses v2 when unpinned", async () => {
    await prepareLoreBudgetJob();
    const preset = (await single("presets")).data.find((p: any) => p.id === presetId);
    onTestFinished(() => patchPreset("presets", presetId, preset));
    await patchPreset("presets", presetId, {
        promptTemplate: [
            { type: "description" },
            { type: "lorebook" },
            { type: "chat", rangeStart: 0, rangeEnd: "end" },
        ],
    });
    const card = (version: string) => ({
        name: `Name ${version}`,
        desc: `Description ${version}`,
        firstMessage: `Greeting ${version} from {{char}}`,
        globalLore: [
            { id: `lore-${version}`, key: "", content: `Lore ${version}`, alwaysActive: true, insertorder: 100 },
        ],
        triggerscript: [trig("start", [ef("v2Impersonate", { role: "user", ...v(`Trigger ${version}`) })])],
    });
    const chaId = await seedCharacter({ name: "Initial", extra: card("v1") });
    const versionId = `${chaId}-v1`;
    setCharacterVersions(server.savePath, chaId, [{ id: versionId, label: "v1", characterVersion: "1", createdAt: 1 }]);
    const head = (await api(`/api/resources/characters/${chaId}`)).body;
    const saved = await batch({
        ops: [
            {
                kind: "characterVersions",
                id: versionId,
                baseRevision: null,
                data: {
                    id: versionId,
                    characterId: chaId,
                    label: "v1",
                    createdAt: 1,
                    card: extractCardSnapshot(head.data),
                },
            },
            {
                kind: "characters",
                id: chaId,
                baseRevision: head.revision,
                data: {
                    ...head.data,
                    ...card("v2"),
                },
            },
        ],
        chats: [
            {
                characterId: chaId,
                chatId: "k",
                baseRevision: (await readChat(chaId)).revision,
                ops: [{ op: "meta", set: { characterVersionId: versionId } }],
            },
        ],
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const pinned = await job("send", chaId);
    expect(pinned.terminal?.type, JSON.stringify(pinned.terminal)).toBe("done");
    const pinnedPrompt = JSON.stringify(bodies.at(-1).messages);
    for (const text of ["Description v1", "Lore v1", "Greeting v1 from Name v1", "Trigger v1"]) {
        expect(pinnedPrompt).toContain(text);
    }
    expect(pinnedPrompt).not.toContain("v2");

    // Start the same chat empty again so the previous turn cannot supply any v1 text.
    const chat = await readChat(chaId);
    const { characterVersionId: _pin, ...unpinned } = chat.data;
    expect(
        (
            await batch({
                chats: [
                    {
                        characterId: chaId,
                        chatId: "k",
                        baseRevision: chat.revision,
                        ops: [{ op: "replace", chat: { ...unpinned, message: [] } }],
                    },
                ],
            })
        ).status,
    ).toBe(200);
    const headJob = await job("send", chaId);
    expect(headJob.terminal?.type, JSON.stringify(headJob.terminal)).toBe("done");
    const headPrompt = JSON.stringify(bodies.at(-1).messages);
    for (const text of ["Description v2", "Lore v2", "Greeting v2 from Name v2", "Trigger v2"]) {
        expect(headPrompt).toContain(text);
    }
    expect(headPrompt).not.toContain("v1");
});

describe("editprocess reuse across sends", () => {
    const injectScripts = [
        { comment: "rewrite", in: "raw", out: "edited", type: "editprocess" },
        {
            comment: "retain previous source text",
            in: "previous \\w+",
            out: "@@repeat_back end_nl",
            type: "editprocess",
        },
        { comment: "save processed source", in: "INJECT", out: "@@inject", type: "editprocess" },
    ];

    it("removes every injected marker from the prompt but writes only changed history text", async () => {
        const chaId = await seedCharacter({
            name: "Script target",
            extra: { firstMessage: "" },
            messages: [
                { role: "user", chatId: "A", data: "INJECTone" },
                { role: "char", chatId: "B", data: "INJECTraw" },
                { role: "user", chatId: "C", data: "INJECTtwo" },
            ],
            customscript: injectScripts.filter((script) => !script.out.startsWith("@@repeat_back")),
        });
        const writes = vi.spyOn(runnerStore, "applyChanges");
        onTestFinished(() => writes.mockRestore());
        const result = await job("send", chaId);
        expect(result.terminal?.type, JSON.stringify(result.terminal)).toBe("done");
        expect(bodies.at(-1).messages).toEqual(
            expect.arrayContaining([
                { role: "user", content: "one" },
                { role: "assistant", content: "edited" },
                { role: "user", content: "two" },
            ]),
        );
        const edits = writes.mock.calls
            .flatMap(([changes]) => (changes.chats ?? []) as ChatGroup[])
            .filter((group) => group.characterId === chaId)
            .flatMap((group) => group.ops.filter((op) => op.op === "setText" && ["A", "B", "C"].includes(op.id)));
        expect(edits).toEqual([{ op: "setText", id: "B", text: "INJECTedited" }]);
    });

    it.each([
        {
            hidden: "disabled message",
            messages: [
                { role: "user", chatId: "A", data: "previous hidden", disabled: true },
                { role: "user", chatId: "B", data: "raw INJECT" },
            ],
            target: "B",
        },
        {
            hidden: "allBefore prefix",
            messages: [
                { role: "user", chatId: "A", data: "untouched" },
                { role: "user", chatId: "B", data: "previous cutoff", disabled: "allBefore" },
                { role: "user", chatId: "C", data: "raw INJECT" },
            ],
            target: "C",
        },
    ])(
        "injects only the eligible target after a $hidden and repeats from unfiltered source history",
        async ({ messages, target }) => {
            const chaId = await seedCharacter({
                name: "Script target",
                extra: { firstMessage: "" },
                messages,
                customscript: injectScripts,
            });
            const result = await job("send", chaId);
            expect(result.terminal?.type, JSON.stringify(result.terminal)).toBe("done");
            const stored: Chat["message"] = (await readChat(chaId)).data.message;
            const previous = messages.at(-2)!.data;
            expect(stored.find((m) => m.chatId === target)?.data).toBe(`edited INJECT\n${previous}`);
            for (const message of messages.filter((m) => m.chatId !== target)) {
                expect(stored.find((m) => m.chatId === message.chatId)?.data).toBe(message.data);
            }
            expect(bodies.at(-1).messages).toEqual(
                expect.arrayContaining([{ role: "user", content: `edited \n${previous}` }]),
            );
        },
    );

    it.each(["insert before target", "delete target"] as const)(
        "keeps the captured injection target when a held plugin callback allows another writer to %s",
        async (change) => {
            const chaId = await seedCharacter({
                name: "Held script",
                extra: { firstMessage: "" },
                messages: [
                    { role: "user", chatId: "A", data: "hidden", disabled: true },
                    { role: "user", chatId: "B", data: "raw INJECT" },
                    { role: "user", chatId: "C", data: "tail" },
                ],
                customscript: injectScripts.filter((script) => !script.out.startsWith("@@repeat_back")),
            });
            const entered = deferred<void>();
            const release = deferred<void>();
            cleanupOnce(() => release.resolve());
            const pending = job(
                "send",
                chaId,
                {},
                {
                    hooks: { ...NO_GENERATION_HOOKS, scripts: ["editprocess"] },
                    answerCallback: async (event) => {
                        if (event.payload.text === "raw INJECT") {
                            entered.resolve();
                            await release.promise;
                        }
                        return { outcome: "answered", value: event.payload.text };
                    },
                },
            );
            try {
                await entered.promise;
                const current = await readChat(chaId);
                const changed = await batch({
                    chats: [
                        {
                            characterId: chaId,
                            chatId: "k",
                            baseRevision: current.revision,
                            ops:
                                change === "delete target"
                                    ? [{ op: "remove", ids: ["B"] }]
                                    : [
                                          {
                                              op: "append",
                                              anchor: { after: "A" },
                                              messages: [{ role: "user", chatId: "inserted", data: "inserted" }],
                                          },
                                      ],
                        },
                    ],
                });
                expect(changed.status, JSON.stringify(changed.body)).toBe(200);
                release.resolve();
                const result = await pending;
                expect(result.terminal?.type, JSON.stringify(result.terminal)).toBe("done");
                const stored: Chat["message"] = (await readChat(chaId)).data.message;
                expect(stored.find((m) => m.chatId === "A")?.data).toBe("hidden");
                expect(stored.find((m) => m.chatId === "C")?.data).toBe("tail");
                if (change === "delete target") expect(stored.some((m) => m.chatId === "B")).toBe(false);
                else {
                    expect(stored.find((m) => m.chatId === "inserted")?.data).toBe("inserted");
                    expect(stored.find((m) => m.chatId === "B")?.data).toBe("edited INJECT");
                }
            } finally {
                release.resolve();
                await pending;
            }
        },
    );

    it("keeps an edit saved while an earlier message is prepared, not the text the script read", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        onTestFinished(() => warn.mockRestore());
        const chaId = await seedCharacter({
            name: "Edited target",
            extra: { firstMessage: "" },
            messages: [
                { role: "user", chatId: "A", data: "head" },
                { role: "user", chatId: "B", data: "raw INJECT" },
            ],
            customscript: injectScripts.filter((script) => !script.out.startsWith("@@repeat_back")),
        });
        let saved: Awaited<ReturnType<typeof batch>> | undefined;
        const result = await job(
            "send",
            chaId,
            {},
            {
                hooks: { ...NO_GENERATION_HOOKS, scripts: ["editprocess"] },
                answerCallback: async (event) => {
                    if (event.payload.text === "head") {
                        saved = await batch({
                            chats: [
                                {
                                    characterId: chaId,
                                    chatId: "k",
                                    baseRevision: (await readChat(chaId)).revision,
                                    ops: [{ op: "setText", id: "B", text: "corrected INJECT" }],
                                },
                            ],
                        });
                    }
                    return { outcome: "answered", value: event.payload.text };
                },
            },
        );
        expect(saved?.status, JSON.stringify(saved?.body)).toBe(200);
        expect(result.terminal?.type, JSON.stringify(result.terminal)).toBe("done");
        const stored: Chat["message"] = (await readChat(chaId)).data.message;
        expect(stored.find((m) => m.chatId === "B")?.data).toBe("corrected INJECT");
        expect(warn).toHaveBeenCalledWith("[Script] @@inject skipped a message edited since the script read it");
        // This request still carries the text it was started with.
        expect(bodies.at(-1).messages).toEqual(expect.arrayContaining([{ role: "user", content: "edited" }]));
    });

    it("lets a second @@inject script build on what the first one wrote", async () => {
        const chaId = await seedCharacter({
            name: "Two injections",
            extra: { firstMessage: "" },
            messages: [{ role: "user", chatId: "A", data: "raw FIRST SECOND" }],
            customscript: [
                injectScripts[0],
                { comment: "first", in: "FIRST ", out: "@@inject", type: "editprocess" },
                { comment: "second", in: " SECOND", out: "@@inject", type: "editprocess" },
            ],
        });
        const result = await job("send", chaId);
        expect(result.terminal?.type, JSON.stringify(result.terminal)).toBe("done");
        const stored: Chat["message"] = (await readChat(chaId)).data.message;
        expect(stored.find((m) => m.chatId === "A")?.data).toBe("edited SECOND");
        expect(bodies.at(-1).messages).toEqual(expect.arrayContaining([{ role: "user", content: "edited" }]));
    });

    it("sends only new history text to the regex worker on the second send", async () => {
        const previousMode = providerState.mode;
        providerState.mode = { chunks: ["First reply."], delayMs: 0 };
        const runScripts = vi.spyOn(server.context.scriptWorkers, "runScripts");
        cleanupOnce(() => {
            runScripts.mockRestore();
            providerState.mode = previousMode;
        });
        const processed = () =>
            runScripts.mock.calls.flatMap(([input]) => (input.mode === "editprocess" ? [input.data] : []));
        const chaId = await seedCharacter({
            name: "Ann",
            extra: { firstMessage: "Greeting." },
            messages: [
                { role: "user", data: "Earlier question.", chatId: "old-user" },
                { role: "char", data: "Earlier answer.", chatId: "old-reply" },
            ],
            customscript: [{ comment: "Keep prose", in: ".+", out: "$&", type: "editprocess" }],
        });

        const first = await job("send", chaId, { input: "First question.", userMessageId: "first-user" });
        expect(first.terminal?.type, JSON.stringify(first.terminal)).toBe("done");
        expect(processed()).toEqual(["Greeting.", "Earlier question.", "Earlier answer.", "First question."]);
        runScripts.mockClear();

        const second = await job("send", chaId, { input: "Second question.", userMessageId: "second-user" });
        expect(second.terminal?.type, JSON.stringify(second.terminal)).toBe("done");
        expect(processed()).toEqual(["First reply.", "Second question."]);
        expect(bodies.at(-1).messages).toEqual(
            expect.arrayContaining([
                { role: "assistant", content: "Greeting." },
                { role: "user", content: "Earlier question." },
                { role: "assistant", content: "Earlier answer." },
                { role: "user", content: "First question." },
                { role: "assistant", content: "First reply." },
                { role: "user", content: "Second question." },
            ]),
        );
    });
});

describe("trigger stage chat copies", () => {
    it("returns detached stage chats and runs selected named and request triggers", async () => {
        const unusedModelService = () => {
            throw new Error("These triggers must not use model services");
        };
        for (const source of ["none", "character", "module"] as const) {
            const stop = { type: "v2StopPromptSending", indent: 0 } as const;
            const triggers: triggerscript[] = [
                { type: "display", comment: "named", conditions: [], effect: [stop] },
                {
                    type: "input",
                    comment: "legacy",
                    conditions: [{ type: "var" }],
                    effect: [{ type: "triggerlua", code: "" }, stop],
                },
            ];
            const chaId = await seedCharacter({
                name: "Ann",
                triggerscript: source === "character" ? triggers : [],
                messages: [
                    { role: "char", data: "hello", chatId: "c1" },
                    { role: "user", data: "hi", chatId: "u1" },
                ],
            });
            const runJob: RunningJob = {
                id: `trigger-copies-${chaId}`,
                kind: "send",
                context: {
                    characterId: chaId,
                    chatId: "k",
                    presetId,
                    modelPresetId,
                    personaId,
                    input: "",
                    chatRevision: runnerStore.chatRevision(chaId, "k")!,
                },
                command: null,
                hooks: NO_GENERATION_HOOKS,
                epoch,
                signal: new AbortController().signal,
                ownerAttached: () => false,
                channel: {
                    notice() {},
                    ask: async () => ({ outcome: "aborted" }),
                    callback: async () => ({ outcome: "refused", refusal: "unregistered", error: "none" }),
                },
                emit() {},
                emitRecords: () => [],
                onClientMessage: () => () => {},
                write() {
                    throw new Error("These triggers must not write");
                },
            };
            const scope = loadJobScope(runnerStore, runnerStoreOptions.kinds, runJob.context);
            if (source === "module") {
                scope.db.modules = [
                    { id: "trigger-module", name: "Trigger module", description: "", trigger: triggers },
                ];
                scope.db.enabledModules = ["trigger-module"];
            }
            const char = scope.db.characters.find((entry) => entry.chaId === chaId);
            if (!char || char.type === "group") throw new Error("Expected the seeded character");
            const setup = createRunSetup(
                runJob,
                {
                    store: runnerStore,
                    kinds: runnerStoreOptions.kinds,
                    lock: runnerStoreOptions.guard!,
                    rootDir,
                    savePath: server.savePath,
                    scriptWorkers: server.context.scriptWorkers,
                    llm: server.context.llmRequests,
                    tokens: { count: unusedModelService, encode: unusedModelService, countLocal: unusedModelService },
                    embeddings: { forJob: unusedModelService },
                    transformers,
                },
                createJobRunState(runJob, server.context.scriptWorkers.createBudget()),
                scope,
                { runCharacterId: chaId, engineCharacterId: chaId },
            );
            const chat = scopeHistoryChat(scope)!;
            scope.request.db.requestRetrys = 1;
            const upstream = vi
                .spyOn(server.context.llmRequests, "runInJob")
                .mockResolvedValueOnce({ type: "fail", result: "Retry" })
                .mockResolvedValue({ type: "success", result: "Done." });
            const formated = [{ role: "user" as const, content: "Request test." }];
            const request = () =>
                setup.bindings.services.request({ formated, bias: {} }, "model", setup.nativeCtx, "send");
            try {
                for (const mode of ["start", "input", "output", "manual"] as const) {
                    const result = await setup.runOnCopy(char, mode, mode === "manual" ? { manualName: "named" } : {});
                    const label = `${source} triggers, ${mode} stage`;
                    if (source === "none") {
                        expect(result, label).toBeNull();
                    } else {
                        expect(result, label).toMatchObject({
                            chat,
                            tokens: 0,
                            stopSending: mode === "manual",
                            sendAIprompt: false,
                            additonalSysPrompt: { start: "", historyend: "", promptend: "" },
                        });
                        result!.chat.message[0].data = "detached";
                        expect(result!.chat.message[0].data, label).toBe("detached");
                        expect(chat.message[0].data, label).toBe("hello");
                    }
                }
                await request();
                expect(upstream.mock.calls.map(([spec]) => spec.arg.formated)).toEqual([formated, formated]);

                if (source !== "none") {
                    const list = source === "module" ? triggers : char.triggerscript;
                    list.push({
                        type: "request",
                        comment: "edit",
                        conditions: [],
                        effect: [
                            {
                                type: "v2SetRequestState",
                                index: "0",
                                indexType: "value",
                                valueType: "value",
                                value: "Edited",
                                indent: 0,
                            },
                        ],
                    });
                    await request();
                    expect(upstream.mock.calls[2][0].arg.formated).toEqual([{ role: "user", content: "Edited" }]);
                    expect(formated[0].content).toBe("Request test.");
                }
            } finally {
                upstream.mockRestore();
            }
            if (source !== "none") {
                // Both code forms select across stages once the legacy condition is gone.
                const script = (source === "module" ? triggers : char.triggerscript)[1];
                script.conditions = [];
                for (const type of ["triggerlua", "triggercode"] as const) {
                    script.effect[0] = { type, code: "" };
                    expect((await setup.runOnCopy(char, "output"))?.stopSending, type).toBe(true);
                }
            }
        }
    });
});

describe("a tool in a request beside the reply", () => {
    const answer = (content: unknown[], stop_reason = "end_turn") => ({
        json: {
            type: "message",
            role: "assistant",
            content,
            stop_reason,
            usage: { input_tokens: 5, output_tokens: 3 },
        },
    });
    const text = (text: string) => ({ type: "text", text });
    const round = answer(
        [text("Let me look."), { type: "tool_use", id: "roll", name: "rollDice", input: { notation: "1d1" } }],
        "tool_use",
    );
    const down = { json: { type: "error", error: { type: "api_error", message: "Internal error" } }, status: 500 };

    /** Changes a whole record and puts it back after the test. */
    async function change(kind: string, edit: (data: any) => unknown) {
        const { data } = await single(kind);
        const write = async (next: unknown) => {
            const { revision } = await single(kind);
            const op = { kind, id: "main", baseRevision: revision ?? null, data: next };
            expect((await batch({ ops: [op] })).status).toBe(200);
        };
        onTestFinished(() => write(data ?? []));
        await write(edit(data));
    }

    beforeEach(async () => {
        const previousMode = providerState.mode;
        onTestFinished(() => {
            providerState.mode = previousMode;
            providerState.respond = null;
        });
        await change("modules", (all) => [
            ...(all ?? []),
            { id: "aside-dice", name: "Dice", mcp: { url: "internal:dice" } },
        ]);
        await change("providers", (all) => ({
            ...all,
            useStreaming: false,
            autoContinueChat: false,
            requestRetrys: 0,
            inlayErrorResponse: false,
        }));
        await change("modelProfiles", (all) =>
            all.map((entry: any) =>
                entry.id === profileId ? { ...entry, customAPIFormat: LLMFormat.Anthropic, maxContext: 600 } : entry,
            ),
        );
    });

    it("gives a trigger's question the model's last answer alone, and the reply all it wrote", async () => {
        const chaId = await seedCharacter({
            name: "Ann",
            chat: { modules: ["aside-dice"] },
            triggerscript: [
                trig("output", [
                    ef("v2Header"),
                    ef("v2RunLLM", { ...v("Give the mood as JSON."), outputVar: "mood", model: "model" }),
                ]),
            ],
        });
        const answers = [round, answer([text("Reply.")]), round, answer([text('{"mood":"happy"}')])];
        providerState.respond = () => answers.shift();

        const { terminal } = await job("send", chaId, { input: "Hello." });

        expect(terminal).toMatchObject({ type: "done" });
        const chat = await readChat(chaId);
        expect(chat.data.scriptstate).toMatchObject({ $mood: '{"mood":"happy"}' });
        // The reply itself keeps what stood before its call.
        expect(texts(chat).at(-1)).toMatch(/^char:Let me look\.\n\n<tool_call>.+<\/tool_call>\n\nReply\.$/s);
    });

    it("stores no summary when the model only announced its tool before the request failed", async () => {
        await change("hypaV3Presets", (all) => ({
            ...all,
            items: all.items.map((item: any) =>
                item.id === all.selectedId ? { ...item, settings: { ...item.settings, budgetMode: "ratio" } } : item,
            ),
        }));
        const chaId = await seedCharacter({
            name: "Ann",
            extra: { supaMemory: true, lowLevelAccess: true },
            chat: { memoryMode: "hypaV3", modules: ["aside-dice"] },
            // A request trigger keeps the summaries inside the send, where a request offers the chat's tools.
            triggerscript: [trig("request", [ef("v2SetVar", { var: "asked", operator: "=", ...v("1") })])],
            messages: Array.from({ length: 8 }, (_, i) => ({
                role: i % 2 ? "char" : "user",
                chatId: `old-${i}`,
                data: `History ${i}: ` + "The party explored the forest and discussed the journey. ".repeat(12),
            })),
        });
        const asked: string[] = [];
        providerState.respond = ({ body }) => {
            const request = JSON.stringify(body);
            if (!request.includes("Summarize")) return answer([text("Reply.")]);
            asked.push(request);
            return request.includes("tool_result") ? down : round;
        };

        const { terminal } = await job("send", chaId, { input: "Go on." });

        expect(asked.length).toBeGreaterThan(0);
        expect((await readChat(chaId)).data.hypaV3Data?.summaries ?? []).toEqual([]);
        expect(terminal).toMatchObject({ type: "error", message: expect.stringContaining("Summarization failed") });
    });
});

describe("stored trigger command jobs", () => {
    it("finishes after the handler following /multisend without a provider request or chat write", async () => {
        const chaId = await seedCharacter({
            name: "Ann",
            messages: [{ role: "user", chatId: "u", data: "keep this message" }],
            triggerscript: [
                trig("manual", [ef("v2Command", v("/multisend a|||b"))]),
                trig("manual", [ef("v2Command", v("/echo finished|/multisend c|/echo leaked"))]),
            ],
        });
        const before = await readChat(chaId);
        const requests = bodies.length;
        const logs = (["log", "warn", "error"] as const).map((level) => vi.spyOn(console, level).mockClear());
        const { terminal, events } = await job("command", chaId, {}, { command: { type: "manual", name: "manual" } });
        expect(events.filter((event) => event.type === "notice").map(({ kind, payload }) => [kind, payload])).toEqual([
            ["alertNormal", { message: "finished" }],
        ]);
        expect(bodies).toHaveLength(requests);
        expect(terminal).toMatchObject({ type: "done", revision: before.revision });
        expect(terminal).not.toHaveProperty("sequence");
        expect(await readChat(chaId)).toEqual(before);
        for (const log of logs) expect(log.mock.calls.flat().join(" ")).not.toMatch(/multisend/i);
    });

    it.each([undefined, false, true])("uses the trigger owner's /speak grant (%s)", async (lowLevelAccess) => {
        const chaId = await seedCharacter({
            name: "Ann",
            extra: { lowLevelAccess },
            triggerscript: [{ ...trig("manual", [ef("v2Command", v("/speak aloud"))]), lowLevelAccess: true }],
        });
        const { events, terminal } = await job("command", chaId, {}, { command: { type: "manual", name: "manual" } });
        expect(terminal?.type).toBe("done");
        expect(
            events.filter((event) => event.type === "notice" && event.kind === "tts").map(({ payload }) => payload),
        ).toEqual(lowLevelAccess ? [{ chaId, text: "aloud" }] : []);
    });

    it.each([undefined, false, true])(
        "uses the trigger owner's grant (%s) for provider token counts",
        async (lowLevelAccess) => {
            vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
            onTestFinished(() => {
                vi.useRealTimers();
            });
            const tokenizers = createTokenizers({ rootDir: REPO_ROOT });
            const local = vi.spyOn(tokenizers, "encode").mockResolvedValue([1, 2, 3, 4, 5]);
            const remote = vi.fn<typeof fetch>(async () => Response.json({ totalTokens: 7 }));
            const counter = tokenCounters.createTokenCounter({ tokenizers, fetchImpl: remote });
            const count = vi.spyOn(runnerTokens, "count").mockImplementation(counter.count);
            const providers = (await single("providers")).data;
            const profile = (await single("modelProfiles")).data.find((item: any) => item.id === profileId);
            const secrets = runnerStoreOptions.kinds.get("llmSecrets")!;
            const original = runnerStore.get(secrets, "main")!;
            try {
                runnerStore.put(
                    secrets,
                    "main",
                    { ...(original.data as object), google: { accessToken: "test-key" } },
                    original.revision,
                );
                await patchPreset("modelProfiles", profileId, { modelId: "gemini-2.5-flash" });
                await patchProviders({ googleClaudeTokenizing: true, useTokenizerCaching: false });
                const enabled = await single("providers");
                const chaId = await seedCharacter({
                    name: "Ann",
                    extra: {
                        lowLevelAccess,
                        globalLore: [
                            {
                                key: "",
                                secondkey: "",
                                content: "lore count",
                                comment: "Lore",
                                insertorder: 100,
                                mode: "normal",
                                alwaysActive: true,
                                selective: false,
                            },
                        ],
                    },
                    triggerscript: [
                        {
                            ...trig("manual", [
                                ef("v2Tokenize", { ...v("native count"), outputVar: "nativeTokens" }),
                                ef("v2SystemPrompt", { ...v("system count"), location: "promptend" }),
                                ef("triggerlua", {
                                    code: 'manual = async(function(id) local n = getTokens(id, "lua count"):await() setChatVar(id, "luaTokens", n) end)',
                                }),
                                ef("v2Command", v("/test_lorebook")),
                            ]),
                            lowLevelAccess: true,
                        },
                    ],
                });
                const { terminal } = await job("command", chaId, {}, { command: { type: "manual", name: "manual" } });
                expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
                expect((await readChat(chaId)).data.scriptstate).toMatchObject({
                    $nativeTokens: lowLevelAccess ? "7" : "5",
                    $luaTokens: lowLevelAccess ? 7 : 5,
                });
                const texts = ["native count", "system count\n\n", "lua count", "lore count"].sort();
                expect(local.mock.calls.map(([, text]) => text).sort()).toEqual(lowLevelAccess ? [] : texts);
                expect(
                    remote.mock.calls
                        .map(([url, init]) => {
                            expect(String(url)).toBe(
                                "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:countTokens?key=test-key",
                            );
                            return JSON.parse(String(init?.body)).contents[0].parts[0].text;
                        })
                        .sort(),
                ).toEqual(lowLevelAccess ? texts : []);
                expect(await single("providers")).toEqual(enabled);
            } finally {
                count.mockRestore();
                await tokenizers.dispose();
                runnerStore.put(secrets, "main", original.data, runnerStore.get(secrets, "main")!.revision);
                await patchPreset("modelProfiles", profileId, profile);
                await patchProviders(providers);
            }
        },
    );
});

it.each([undefined, false, true])(
    "uses the input trigger owner's grant (%s) to write the chat's bound persona during a send",
    async (lowLevelAccess) => {
        await prepareLoreBudgetJob();
        const original = await single("personas");
        const bound = { ...original.data[0], id: "other-persona", personaPrompt: "original prompt" };
        const put = async (data: unknown, baseRevision: string) => {
            expect((await batch({ ops: [{ kind: "personas", id: "main", data, baseRevision }] })).status).toBe(200);
        };
        await put([...original.data, bound], original.revision);
        try {
            const seeded = await single("personas");
            const chaId = await seedCharacter({
                name: "Ann",
                extra: { lowLevelAccess },
                chat: { bindedPersona: bound.id },
                triggerscript: [
                    { ...trig("input", [ef("v2SetPersonaDesc", v("updated prompt"))]), lowLevelAccess: true },
                ],
            });
            const requests = bodies.length;
            const { terminal } = await job("send", chaId, { input: "hello", personaId: bound.id });
            expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
            expect(bodies).toHaveLength(requests + 1);
            const after = await single("personas");
            expect(after.data).toEqual(
                seeded.data.map((persona: { id: string }) =>
                    lowLevelAccess && persona.id === bound.id
                        ? { ...persona, personaPrompt: "updated prompt" }
                        : persona,
                ),
            );
            if (!lowLevelAccess) expect(after.revision).toBe(seeded.revision);
        } finally {
            await put(original.data, (await single("personas")).revision);
        }
    },
);

describe("a card edited while its reply is written", () => {
    /** Reads one field and writes it back with a mark, as a card's own bookkeeping trigger does. */
    const append = (field: string, mark: string) => [
        ef(`v2Get${field}`, { outputVar: "text" }),
        ef(`v2Set${field}`, v(`{{getvar::text}}${mark}`)),
    ];
    const readCard = async (chaId: string) => (await api(`/api/resources/characters/${chaId}`)).body;
    async function editCard(chaId: string, patch: Record<string, unknown>) {
        const { revision, data } = await readCard(chaId);
        const op = { kind: "characters", id: chaId, baseRevision: revision, data: { ...data, ...patch } };
        expect((await batch({ ops: [op] })).status).toBe(200);
    }
    async function editPersonaPrompt(personaPrompt: string) {
        const { revision, data } = await single("personas");
        const personas = data.map((entry: any) => (entry.id === personaId ? { ...entry, personaPrompt } : entry));
        const op = { kind: "personas", id: "main", baseRevision: revision, data: personas };
        expect((await batch({ ops: [op] })).status).toBe(200);
    }
    const readPersonaPrompt = async () =>
        (await single("personas")).data.find((entry: any) => entry.id === personaId).personaPrompt;
    /** Runs `edit` once, while the first request of the send is held. */
    function editDuringRequest(edit: () => Promise<void>) {
        providerState.onRequest = async () => {
            providerState.onRequest = null;
            await edit();
        };
        onTestFinished(() => {
            providerState.onRequest = null;
        });
    }

    it("appends an output trigger's text to the description, global note, and persona prompt saved meanwhile", async () => {
        await prepareLoreBudgetJob();
        const persona = (await readPersonaPrompt()) ?? "";
        onTestFinished(() => editPersonaPrompt(persona));
        await editPersonaPrompt("Old persona");
        const chaId = await seedCharacter({
            name: "Ann",
            extra: { desc: "Old description", replaceGlobalNote: "Old note" },
            triggerscript: [
                trig("output", [
                    ...append("CharacterDesc", " [mark]"),
                    ...append("ReplaceGlobalNote", " [mark]"),
                    ...append("PersonaDesc", " [mark]"),
                ]),
            ],
        });
        editDuringRequest(async () => {
            await editCard(chaId, { desc: "New description", replaceGlobalNote: "New note" });
            await editPersonaPrompt("New persona");
        });
        expect(await runPromptJob("send", chaId, { input: "hello" })).toMatchObject({ type: "done" });
        const { desc, replaceGlobalNote } = (await readCard(chaId)).data;
        expect({ desc, replaceGlobalNote, persona: await readPersonaPrompt() }).toEqual({
            desc: "New description [mark]",
            replaceGlobalNote: "New note [mark]",
            persona: "New persona [mark]",
        });
    });

    it.each([
        ["an edit saved meanwhile", "New persona", "New persona [output]"],
        ["the start trigger's own change", null, "Old persona [start] [output]"],
    ])("builds an output trigger's {{persona}} on %s, and keeps the macro elsewhere", async (_on, edit, stored) => {
        await prepareLoreBudgetJob();
        const persona = (await readPersonaPrompt()) ?? "";
        onTestFinished(() => editPersonaPrompt(persona));
        await editPersonaPrompt("Old persona");
        const mark = (type: string) => trig(type, [ef("v2SetPersonaDesc", v(`{{persona}} [${type}]`))]);
        const chaId = await seedCharacter({
            name: "Ann",
            extra: { desc: "Knows {{persona}}" },
            triggerscript: [mark("start"), mark("output")],
            customscript: [{ comment: "sign", in: "Reply", out: "Reply to {{persona}}", type: "editoutput" }],
        });
        editDuringRequest(async () => {
            expect(await readPersonaPrompt()).toBe("Old persona [start]");
            if (edit) await editPersonaPrompt(edit);
        });
        expect(await runPromptJob("send", chaId, { input: "I am {{persona}}" })).toMatchObject({ type: "done" });
        expect(await readPersonaPrompt()).toBe(stored);
        // The prompt, the message and the regex script keep the persona of the send's start.
        const sent = JSON.stringify(bodies.at(-1).messages);
        expect(sent).toContain("Knows Old persona");
        expect(sent).toContain("I am Old persona");
        expect(sent).not.toContain("[start]");
        expect(texts(await readChat(chaId)).at(-1)).toBe("char:Reply to Old persona.");
    });

    it("keeps what the start trigger wrote, and an auto-continue round starts from the card as saved", async () => {
        await prepareLoreBudgetJob();
        await patchProviders({ autoContinueChat: true });
        providerState.mode = { chunks: ["No end"], delayMs: 0 };
        const chaId = await seedCharacter({
            name: "Ann",
            extra: { desc: "Old" },
            triggerscript: [
                trig("start", append("CharacterDesc", " [start]")),
                trig("output", append("CharacterDesc", " [output]")),
            ],
        });
        const requests = bodies.length;
        editDuringRequest(async () => {
            expect((await readCard(chaId)).data.desc).toBe("Old [start]");
            await editCard(chaId, { desc: "New" });
            // The second round's answer ends the reply.
            providerState.onRequest = async () => {
                providerState.mode = { chunks: ["Done."], delayMs: 0 };
            };
        });
        expect(await runPromptJob("send", chaId, { input: "hello" })).toMatchObject({ type: "done" });
        expect(bodies).toHaveLength(requests + 2);
        expect((await readCard(chaId)).data.desc).toBe("New [output] [start] [output]");
    });
});

describe("comments and hidden keys in a message", () => {
    const typed = "Hi {{comment::note to self}}{{hidden_key::dragon}}";
    beforeEach(async () => {
        await prepareLoreBudgetJob();
        const preset = (await single("presets")).data.find((p: any) => p.id === presetId);
        onTestFinished(() => patchPreset("presets", presetId, preset));
        await patchPreset("presets", presetId, {
            promptTemplate: [{ type: "lorebook" }, { type: "chat", rangeStart: 0, rangeEnd: "end" }],
            regex: [],
        });
    });
    const dragon = { key: "dragon", comment: "Dragon", content: "Dragon lore", insertorder: 100, mode: "normal" };

    it("keeps both as written, activates the entry of the hidden key, and sends neither", async () => {
        const older = "Welcome{{comment::added with the editor}}.";
        const chaId = await seedCharacter({
            name: "Ann",
            messages: [{ role: "char", chatId: "older", data: older }],
            extra: { globalLore: [dragon] },
        });
        for (const input of [typed, "And then?"]) {
            const { terminal } = await job("send", chaId, { input });
            expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
            expect(texts(await readChat(chaId)).slice(0, 2)).toEqual([`char:${older}`, `user:${typed}`]);
            const { messages } = bodies.at(-1);
            expect(messages).toContainEqual({ role: "system", content: "Dragon lore" });
            expect(messages).toContainEqual({ role: "assistant", content: "Welcome." });
            expect(messages).toContainEqual({ role: "user", content: "Hi" });
            expect(JSON.stringify(messages)).not.toMatch(/note to self|editor|dragon|comment|hidden/);
        }
    });
});

describe("automatic translation of a send's messages", () => {
    /** Polls the chat until `condition` holds on it. */
    async function chatUntil(chaId: string, condition: (chat: any) => boolean) {
        let chat!: Awaited<ReturnType<typeof readChat>>;
        await waitFor(async () => condition((chat = await readChat(chaId)).data), undefined, 25);
        return chat;
    }
    const translations = (chat: { data: any }) =>
        chat.data.message.map((m: any) => [m.chatId, m.translation?.text ?? null]);
    const translating = (events: any[]) => notices(events, "translating").map((event) => event.payload);
    /** A deferred hold for the translation requests (the non-streaming ones); the sends run on. */
    function holdTranslations() {
        let release!: () => void;
        const released = new Promise<void>((resolve) => (release = resolve));
        providerState.onRequest = async () => {
            if (!bodies.at(-1).stream) {
                await released;
            }
        };
        return release;
    }

    beforeAll(async () => {
        await patchSection("memoryTranslateMedia", {
            translator: "ko",
            translatorType: "llm",
            llmTranslationTarget: "message",
        });
        providerState.plainAnswer = (body) => `번역: ${body.messages.at(-1).content}`;
    });
    afterAll(async () => {
        providerState.onRequest = null;
        providerState.plainAnswer = null;
        await patchSection("memoryTranslateMedia", { translator: "", translatorType: "google" });
    });
    afterEach(() => {
        providerState.onRequest = null;
    });

    it.each([false, true])(
        "keeps the stored original and translates only the reply with translateBotOnly=%s",
        async (translateBotOnly) => {
            await prepareLoreBudgetJob();
            const appendedAt = Date.now();
            const chaId = await seedCharacter({ name: "Ann", chat: { autoTranslate: true, translateBotOnly } });
            const released = deferred<void>();
            let requests = 0;
            providerState.onRequest = async () => {
                if (++requests > 1) await released.promise;
            };
            const before = bodies.length;
            const cleanup = cleanupOnce(() => released.resolve());
            try {
                const result = await job("send", chaId, {
                    input: "hi you",
                    userMessageId: "draft-user",
                    inputOriginal: "Original words",
                });
                expect(result.terminal?.type, JSON.stringify(result.terminal)).toBe("done");
                const replyId = (result.terminal as Extract<GenerationTerminalEvent, { type: "done" }>).messageId;
                expect(translating(result.events)).toEqual([{ chaId, chatId: "k", messageIds: [replyId] }]);
                expect(server.context.translationRunner.runningCount()).toBe(1);
            } finally {
                cleanup();
                await server.context.translationRunner.drain();
            }
            // Draining under the frozen clock waits for the actual translation work, not a deadline.
            expect(bodies).toHaveLength(before + 2);
            const [user, reply] = (await readChat(chaId)).data.message;
            expect(user.translation).toEqual({
                text: "Original words",
                sourceHash: translationSourceHash("hello you"),
                targetLanguage: "original",
                translatedAt: appendedAt,
            });
            expect(storedTranslation(user)).toBe("Original words");
            expect(storedTranslation(reply)).not.toBeNull();
        },
    );

    it(
        "hands the reply and the user message over before done and tells the tab, without waiting: a second send runs while the translations are held, then they land",
        async () => {
            const chaId = await seedCharacter({ name: "Ann", chat: { autoTranslate: true } });
            providerState.mode = { chunks: ["Reply one."], delayMs: 0 };
            const before = bodies.length;
            const release = holdTranslations();
            try {
                const { events, terminal } = await job("send", chaId, { input: "hi you", userMessageId: "user-1" });
                expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
                const chat = await readChat(chaId);
                const replyId = chat.data.message[1].chatId;
                // The notice names the replies first, then the user message, and precedes `done`.
                expect(translating(events)).toEqual([{ chaId, chatId: "k", messageIds: [replyId, "user-1"] }]);
                expect(
                    events.findIndex((event) => event.type === "notice" && event.kind === "translating"),
                ).toBeLessThan(events.findIndex((event) => event.type === "done"));
                expect(translations(chat)).toEqual([
                    ["user-1", null],
                    [replyId, null],
                ]);
                // The two translation requests reach the provider (non-streaming, the source text in each) and are held.
                await waitFor(() => bodies.length === before + 3);
                const held = bodies.slice(before + 1);
                expect(held.map((body) => body.stream ?? false)).toEqual([false, false]);
                expect(held.map((body) => body.messages.at(-1).content).sort()).toEqual(["Reply one.", "hello you"]);
                expect(server.context.translationRunner.runningCount()).toBe(2);

                // The send did not wait: another send on the same chat runs to its end meanwhile.
                providerState.mode = { chunks: ["Reply two."], delayMs: 0 };
                const second = await job("send", chaId, { input: "again", userMessageId: "user-2" });
                expect(second.terminal?.type, JSON.stringify(second.terminal)).toBe("done");
                expect(server.context.translationRunner.runningCount()).toBe(4);
                const secondReply = (second.terminal as any).messageId as string;
                expect(translating(second.events)).toEqual([
                    { chaId, chatId: "k", messageIds: [secondReply, "user-2"] },
                ]);
                expect(translations(await readChat(chaId))).toEqual([
                    ["user-1", null],
                    [replyId, null],
                    ["user-2", null],
                    [secondReply, null],
                ]);

                release();
                const done = await chatUntil(chaId, (data) => data.message.every((m: any) => m.translation));
                expect(translations(done)).toEqual([
                    ["user-1", "번역: hello you"],
                    [replyId, "번역: Reply one."],
                    ["user-2", "번역: again"],
                    [secondReply, "번역: Reply two."],
                ]);
                expect(done.data.message[1].translation).toMatchObject({
                    sourceHash: translationSourceHash("Reply one."),
                    targetLanguage: "ko",
                });
                await waitFor(() => server.context.translationRunner.runningCount() === 0);
                // A reply with a fresh translation is not handed over again (the user message's text is new).
                providerState.mode = { chunks: ["Reply three."], delayMs: 0 };
                const third = await job("continue", chaId);
                expect(third.terminal?.type).toBe("done");
                expect(translating(third.events)).toEqual([{ chaId, chatId: "k", messageIds: [secondReply] }]);
                const continued = await chatUntil(
                    chaId,
                    (data) => data.message.at(-1).translation?.text !== "번역: Reply two.",
                );
                expect(continued.data.message.at(-1).translation.text).toBe("번역: Reply two.Reply three.");
            } finally {
                release();
            }
        },
        SLOW,
    );

    it(
        "a bot-only send hands only the reply; a chat that does not auto-translate hands nothing",
        async () => {
            providerState.mode = { chunks: ["Reply."], delayMs: 0 };
            const botOnly = await seedCharacter({ name: "Ann", chat: { autoTranslate: true, translateBotOnly: true } });
            const only = await job("send", botOnly, { input: "hi", userMessageId: "u1" });
            expect(only.terminal?.type).toBe("done");
            const onlyReply = (only.terminal as any).messageId as string;
            expect(translating(only.events)).toEqual([{ chaId: botOnly, chatId: "k", messageIds: [onlyReply] }]);
            await chatUntil(botOnly, (data) => data.message[1].translation);
            expect(translations(await readChat(botOnly))).toEqual([
                ["u1", null],
                [onlyReply, "번역: Reply."],
            ]);

            const plain = await seedCharacter({ name: "Ann" });
            await waitFor(() => server.context.translationRunner.runningCount() === 0);
            const before = bodies.length;
            // The handover is decided by the runner before `done`, and a run it starts counts at once.
            const handOff = vi.spyOn(server.context.translationRunner, "handOff");
            try {
                const off = await job("send", plain, { input: "hi", userMessageId: "u1" });
                expect(off.terminal?.type).toBe("done");
                expect(translating(off.events)).toEqual([]);
                expect(handOff).toHaveBeenCalledTimes(1);
                expect(handOff.mock.results[0]).toEqual({ type: "return", value: [] });
                expect(server.context.translationRunner.runningCount()).toBe(0);
                expect(bodies.length).toBe(before + 1);
                expect(translations(await readChat(plain))).toEqual([
                    ["u1", null],
                    [(off.terminal as any).messageId, null],
                ]);
            } finally {
                handOff.mockRestore();
            }
        },
        SLOW,
    );

    it(
        "an aborted send hands nothing over: no notice, and neither its partial reply nor its user message is translated",
        async () => {
            const chaId = await seedCharacter({ name: "Ann", chat: { autoTranslate: true } });
            const stalled = deferred<void>();
            providerState.mode = {
                chunks: ["First.", " Never."],
                delayMs: 0,
                holdBeforeChunk: { index: 1, until: stalled.promise },
            };
            const before = bodies.length;
            // The handover is decided by the runner before it returns, and the job ends only then.
            const handOff = vi.spyOn(server.context.translationRunner, "handOff");
            const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
            const cleanup = cleanupOnce(() => {
                clock.mockRestore();
                handOff.mockRestore();
                stalled.resolve();
            });
            try {
                const { events, terminal } = await job(
                    "send",
                    chaId,
                    { input: "hi", userMessageId: "u1" },
                    { abortAfterChunks: 1 },
                );
                expect(terminal).toMatchObject({ type: "error", status: 499, reason: "aborted" });
                expect(translating(events)).toEqual([]);
                expect(handOff).not.toHaveBeenCalled();
                expect(bodies.length).toBe(before + 1);
                expect(server.context.translationRunner.runningCount()).toBe(0);
                expect(translations(await readChat(chaId))).toEqual([
                    ["u1", null],
                    [expect.any(String), null],
                ]);
                expect(texts(await readChat(chaId))).toEqual(["user:hello", "char:First."]);
            } finally {
                cleanup();
            }
        },
        SLOW,
    );
});

describe("chat activity without character writes", () => {
    const replyTime = Date.parse("2026-10-29T00:00:00Z");
    const readOwner = async (id: string) => (await api(`/api/resources/characters/${id}`)).body;
    const readSummary = async (id: string) =>
        (await api("/api/resources/read", { method: "POST", body: JSON.stringify({ chatSummaryCollections: [id] }) }))
            .body.chatSummaryCollections[0].chats[0];

    /** Observes the actual feed; a later seed is a barrier for all preceding publications. */
    async function activityFeed() {
        const ws = new WebSocket(
            `${base.replace("http", "ws")}/api/events/ws?risu-auth=${encodeURIComponent(await signer.jwt())}`,
        );
        const close = cleanupOnce(() => ws.close());
        const frames: EventFeedFrame[] = [];
        const listeners = new Set<() => void>();
        ws.onmessage = (message) => {
            frames.push(JSON.parse(String(message.data)));
            for (const listener of listeners) listener();
        };
        const until = (matches: (frame: EventFeedFrame) => boolean) =>
            new Promise<void>((resolve) => {
                const check = () => {
                    if (frames.some(matches)) {
                        listeners.delete(check);
                        resolve();
                    }
                };
                listeners.add(check);
                check();
            });
        await until((frame) => frame.type === "hello");
        return {
            frames,
            close,
            async drain() {
                const marker = await seedCharacter({ name: "Feed barrier" });
                await until(
                    (frame) =>
                        frame.type === "change" &&
                        frame.changes.resources.some((entry) => entry.kind === "characters" && entry.id === marker),
                );
            },
        };
    }

    it.each([
        { label: "send", kind: "send", streaming: true },
        { label: "streamed continue", kind: "continue", streaming: true },
        { label: "non-streamed continue", kind: "continue", streaming: false },
        { label: "reroll", kind: "reroll", streaming: true },
        { label: "preview", kind: "preview", streaming: true },
        { label: "previewPrompt", kind: "previewPrompt", streaming: true },
    ])(
        "$label keeps owner revisions and character feed entries unchanged while recording only written replies as activity",
        async ({ kind, streaming }) => {
            vi.useFakeTimers({ toFake: ["Date"] });
            vi.setSystemTime(replyTime);
            const restoreClock = cleanupOnce(() => vi.useRealTimers());
            const providers = (await single("providers")).data;
            const cleanup = cleanupOnce(() => {
                providerState.onRequest = null;
                providerState.plainAnswer = null;
                restoreClock();
            });
            let feed: Awaited<ReturnType<typeof activityFeed>> | undefined;
            try {
                await patchProviders({ useStreaming: streaming });
                providerState.mode = { chunks: ["Reply."], delayMs: 0 };
                const owner = await seedCharacter({
                    name: "Owner",
                    extra: { lastInteraction: replyTime + 86_400_000 },
                    messages: [
                        { role: "user", data: "earlier", chatId: "u0", time: 900 },
                        { role: kind === "continue" ? "char" : "user", data: "Before.", chatId: "tail", time: 100 },
                    ],
                });
                const before = await readOwner(owner);
                const chatBefore = await readChat(owner);
                expect((await readSummary(owner)).lastMessageAt).toBe(100);
                feed = await activityFeed();
                const result = await job(kind, owner, kind === "send" ? { input: "hello", userMessageId: "u1" } : {});
                expect(result.terminal?.type, JSON.stringify(result.terminal)).toBe("done");
                expect(await readOwner(owner)).toEqual(before);
                const after = await readChat(owner);
                if (kind === "preview" || kind === "previewPrompt") {
                    expect(after.data.message).toEqual(chatBefore.data.message);
                    expect((await readSummary(owner)).lastMessageAt).toBe(100);
                } else {
                    expect(after.data.message.at(-1)).toMatchObject({ role: "char", time: replyTime });
                    expect(after.data.message.at(-1).data).toContain("Reply.");
                    if (kind === "continue") expect(after.data.message.at(-1).chatId).toBe("tail");
                    expect((await readSummary(owner)).lastMessageAt).toBe(replyTime);
                }
                await feed.drain();
                expect(
                    feed.frames
                        .flatMap((frame) => (frame.type === "change" ? frame.changes.resources : []))
                        .filter((entry) => entry.kind === "characters" && entry.id === owner),
                ).toEqual([]);
            } finally {
                feed?.close();
                cleanup();
                await patchProviders({ useStreaming: providers.useStreaming });
            }
        },
        SLOW,
    );

    it(
        "saves a concurrent character edit on the tab's original revision while a send is waiting for its provider",
        async () => {
            vi.useFakeTimers({ toFake: ["Date"] });
            vi.setSystemTime(replyTime);
            const entered = deferred<void>();
            const release = deferred<void>();
            const cleanup = cleanupOnce(() => {
                release.resolve();
                providerState.onRequest = null;
                vi.useRealTimers();
            });
            let running: ReturnType<typeof job> | undefined;
            try {
                providerState.mode = { chunks: ["Reply."], delayMs: 0 };
                const owner = await seedCharacter({ name: "Editable", extra: { lastInteraction: 500 } });
                const held = await readOwner(owner);
                providerState.onRequest = async () => {
                    entered.resolve();
                    await release.promise;
                };
                running = job("send", owner, { input: "hello", userMessageId: "u1" });
                await entered.promise;
                const saved = await batch({
                    ops: [
                        {
                            kind: "characters",
                            id: owner,
                            baseRevision: held.revision,
                            patch: { set: { desc: "edited while sending" } },
                        },
                    ],
                });
                expect(saved.status, JSON.stringify(saved.body)).toBe(200);
                release.resolve();
                const result = await running;
                expect(result.terminal?.type, JSON.stringify(result.terminal)).toBe("done");
                const after = await readOwner(owner);
                expect(after.revision).toBe(saved.body.results[0].revision);
                expect(after.data).toMatchObject({ desc: "edited while sending", lastInteraction: 500 });
                expect((await readSummary(owner)).lastMessageAt).toBe(replyTime);
            } finally {
                cleanup();
                await running;
            }
        },
        SLOW,
    );
});

describe("buffered output hooks", () => {
    const raw = "Buffered provider answer.";
    const previous = {
        chatId: "r",
        role: "char",
        data: "Previous reply.",
        candidates: [
            { id: "first", data: "First reply." },
            { id: "previous", data: "Previous reply." },
        ],
        selected: 1,
        candidatesRevision: 3,
    };
    let providers: Record<string, unknown>;
    let previousMode: typeof providerState.mode;
    beforeEach(async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
        providers = (await single("providers")).data;
        previousMode = providerState.mode;
        await patchProviders({
            useStreaming: false,
            halfStreaming: false,
            autoContinueChat: false,
            inlayErrorResponse: false,
            presetChain: "",
            requestRetrys: 0,
        });
        providerState.mode = { chunks: [raw], delayMs: 0 };
    });
    afterEach(async () => {
        await patchProviders(providers);
        providerState.mode = previousMode;
        vi.useRealTimers();
    });

    async function runHook(kind: "send" | "reroll", fail: boolean) {
        const chaId = await seedCharacter({
            name: "Output hook",
            messages: [{ chatId: "u", role: "user", data: "Question." }, ...(kind === "reroll" ? [previous] : [])],
        });
        let during: Chat["message"] = [];
        const result = await job(kind, chaId, kind === "reroll" ? { rerollMessageId: "r" } : {}, {
            hooks: { ...NO_GENERATION_HOOKS, scripts: ["editoutput"] },
            answerCallback: async () => {
                during = (await readChat(chaId)).data.message.filter(
                    (message: Chat["message"][number]) => message.role === "char",
                );
                return fail
                    ? { outcome: "failed", failure: "hook", error: "output hook broke" }
                    : { outcome: "answered", value: "Processed reply." };
            },
        });
        expect(result.events.filter((event) => event.type === "callback")).toMatchObject([
            { name: "editoutput", payload: { text: raw } },
        ]);
        const stored: Chat["message"] = (await readChat(chaId)).data.message;
        expect(stored[0]).toEqual({ chatId: "u", role: "user", data: "Question." });
        return { ...result, during, replies: stored.filter((message) => message.role === "char") };
    }

    it("retains the raw buffered reply when an output hook fails with a script error", async () => {
        const result = await runHook("send", true);
        expect(result.terminal).toMatchObject({
            type: "error",
            status: 500,
            stage: "script",
            message: "The editoutput plugin hook failed: output hook broke",
        });
        expect(result.replies).toMatchObject([{ data: raw, generationInfo: { generationId: expect.any(String) } }]);
        expect(result.during).toMatchObject([
            {
                chatId: result.replies[0].chatId,
                data: raw,
                generationInfo: { generationId: result.replies[0].generationInfo!.generationId },
            },
        ]);
    });

    it("processes the one buffered reply already stored when the output hook starts", async () => {
        const result = await runHook("send", false);
        expect(result.terminal).toMatchObject({ type: "done" });
        expect(result.during).toMatchObject([{ data: raw, generationInfo: { generationId: expect.any(String) } }]);
        expect(result.replies).toMatchObject([
            {
                chatId: result.during[0].chatId,
                data: "Processed reply.",
                generationInfo: { generationId: result.during[0].generationInfo!.generationId },
            },
        ]);
    });

    it("stores a buffered in-place reroll before its hook and restores the previous candidate on failure", async () => {
        const result = await runHook("reroll", true);
        expect(result.terminal).toMatchObject({ type: "error", status: 500, stage: "script" });
        expect(result.during).toMatchObject([
            { chatId: "r", data: raw, generationInfo: { generationId: expect.any(String) } },
        ]);
        expect(result.replies).toMatchObject([{ ...previous, candidatesRevision: expect.any(Number) }]);
    });
});

describe("OOC previews", () => {
    const history = { type: "chat", rangeStart: 0, rangeEnd: "end" };
    const plain = (text: string) => ({ type: "plain", type2: "normal", role: "system", text });
    const log = (anchorMessageId: string | null = "anchor") => ({
        earlier: {
            id: "earlier",
            segment: "discussion",
            anchorMessageId,
            question: "Earlier question",
            answer: "Earlier answer",
            time: 1,
        },
        target: { id: "target", segment: "discussion", anchorMessageId, question: "Current question", time: 2 },
    });
    const messages = [
        { role: "user", chatId: "anchor", data: "Story at anchor" },
        { role: "char", chatId: "after", data: "STORY AFTER ANCHOR" },
    ];
    const tail = [
        { role: "user", content: "Earlier question" },
        { role: "assistant", content: "Earlier answer" },
        { role: "user", content: "Current question" },
    ];
    const previewResult = (result: Awaited<ReturnType<typeof job>>) => {
        expect(result.terminal, JSON.stringify(result.terminal)).toMatchObject({ type: "done" });
        if (result.terminal?.type !== "done") throw new Error(JSON.stringify(result.terminal));
        return result.terminal.result as import("../../../shared/jobs.ts").GenerationPreviewResult;
    };
    const contents = (result: import("../../../shared/jobs.ts").GenerationPreviewResult) =>
        result.messages.map(({ role, content }) => ({ role, content }));
    let preset: any;
    let profile: any;
    let providers: any;
    let memory: any;
    beforeEach(async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
        vi.setSystemTime(new Date("2026-11-01T00:00:00Z"));
        preset = (await single("presets")).data.find((entry: any) => entry.id === presetId);
        profile = (await single("modelProfiles")).data.find((entry: any) => entry.id === profileId);
        providers = (await single("providers")).data;
        memory = (await single("memoryTranslateMedia")).data;
        await patchProviders({ presetChain: "", useStreaming: false, inlayErrorResponse: false, requestRetrys: 0 });
        await patchPreset("modelProfiles", profileId, { maxContext: 4000 });
        await patchPreset("presets", presetId, {
            regex: [],
            maxResponse: 100,
            promptTemplate: [history],
            oocToggles: { flag: "1", other: "1" },
            customToggle: "flag=Flag\nother=Other",
            promptSettings: { ...preset.promptSettings, trimStartNewChat: true, sendName: false },
        });
        providerState.onRequest = null;
        providerState.plainAnswer = null;
    });
    afterEach(async () => {
        providerState.onRequest = null;
        providerState.plainAnswer = null;
        await patchPreset("presets", presetId, preset);
        await patchPreset("modelProfiles", profileId, profile);
        await patchProviders(providers);
        await patchSection("memoryTranslateMedia", memory);
        vi.useRealTimers();
    });

    it("keeps ordinary preview messages and result shape when the chat has OOC data", async () => {
        const seed = (chat: Record<string, unknown>) =>
            seedCharacter({ name: "Ann", extra: { firstMessage: "" }, messages, chat });
        const baseline = previewResult(await job("preview", await seed({})));
        const withOoc = previewResult(await job("preview", await seed({ oocLog: log(), oocToggles: { flag: "1" } })));
        expect(withOoc.messages).toEqual(baseline.messages);
        expect(contents(withOoc)).toEqual(
            messages.map(({ role, data }) => ({ role: role === "char" ? "assistant" : role, content: data })),
        );
        expect(withOoc).not.toHaveProperty("ooc");
    });

    it.each([
        { label: "preset toggles", anchor: "anchor", chatToggles: undefined, expected: "ON/1/1" },
        {
            label: "chat toggles replacing the preset",
            anchor: "anchor",
            chatToggles: { flag: "0" },
            expected: "OFF/0/0",
        },
        { label: "a null anchor", anchor: null, chatToggles: undefined, expected: "ON/1/1" },
    ])("uses the anchored history and OOC tail with $label", async ({ anchor, chatToggles, expected }) => {
        await patchPreset("presets", presetId, {
            promptTemplate: [
                plain(
                    "{{#when::toggle::flag}}ON{{:else}}OFF{{/when}}/{{getglobalvar::toggle_flag}}/{{getglobalvar::toggle_other}}",
                ),
                history,
            ],
        });
        const chaId = await seedCharacter({
            name: "Ann",
            extra: { firstMessage: "" },
            messages,
            chat: {
                oocLog: log(anchor),
                GLGlobalVariables: { toggle_flag: "0", toggle_other: "0" },
                ...(chatToggles ? { oocToggles: chatToggles } : {}),
            },
        });
        const before = JSON.stringify(await readChat(chaId));
        const result = previewResult(await job("preview", chaId, { oocExchangeId: "target" }));
        expect(result.ooc).toBe(true);
        expect(contents(result)).toEqual([
            { role: "system", content: expected },
            ...(anchor === null ? [] : [{ role: "user", content: "Story at anchor" }]),
            ...tail,
        ]);
        const tailIds = result.messages.slice(-tail.length).map((row) => row.memo);
        expect(
            tailIds.every((id) => typeof id === "string" && id.length > 0 && !messages.some((m) => m.chatId === id)),
        ).toBe(true);
        expect(new Set(tailIds).size).toBe(tail.length);
        expect(JSON.stringify(await readChat(chaId))).toBe(before);
    });

    it.each([false, true])(
        "keeps CBS, regex, variables and trimming on the copy when assembly fails: %s",
        async (fail) => {
            await patchPreset("modelProfiles", profileId, { maxContext: 600 });
            await patchPreset("presets", presetId, { promptTemplate: [plain("Variable={{getvar::local}}"), history] });
            const chaId = await seedCharacter({
                name: "Ann",
                extra: { firstMessage: "" },
                chat: { oocLog: log(), GLGlobalVariables: { toggle_flag: "0" }, scriptstate: { $local: "stored" } },
                messages: [
                    { role: "user", chatId: "old", data: "TRIM THIS HISTORY ".repeat(400) },
                    {
                        role: "char",
                        chatId: "cbs",
                        data: "{{setvar::local::copy}}{{#when::toggle::flag}}Forced history{{:else}}Stored history{{/when}}",
                    },
                    { role: "user", chatId: "anchor", data: "raw INJECT" },
                    messages[1],
                ],
                customscript: [
                    { comment: "rewrite", in: "raw", out: "rewritten", type: "editprocess", flag: "g", ableFlag: true },
                    {
                        comment: "save processed text",
                        in: "INJECT",
                        out: "@@inject",
                        type: "editprocess",
                        flag: "g",
                        ableFlag: true,
                    },
                ],
                triggerscript: [
                    trig("start", [ef("v2Impersonate", { role: "user", ...v("START MUST NOT RUN") })]),
                    ...(fail
                        ? [
                              trig("manual", [
                                  {
                                      type: "triggerlua",
                                      code: `listenEdit("editRequest", function(id, data) return {{role="system", content=string.rep("Overfull request ", 1000)}} end)`,
                                  },
                              ]),
                          ]
                        : []),
                ],
            });
            const before = JSON.stringify(await readChat(chaId));
            const result = await job("preview", chaId, { oocExchangeId: "target" });
            expect(JSON.stringify(await readChat(chaId))).toBe(before);
            if (fail) {
                expect(result.terminal).toMatchObject({
                    type: "error",
                    message: expect.stringContaining("At token rechecking"),
                });
            } else {
                expect(contents(previewResult(result))).toEqual([
                    { role: "system", content: "Variable=copy" },
                    { role: "assistant", content: "Forced history" },
                    { role: "user", content: "rewritten" },
                    ...tail,
                ]);
            }
        },
    );

    it("keeps an interleaved writer's stored edit and lets editRequest read and edit only the preview copy", async () => {
        const chaId = await seedCharacter({
            name: "Ann",
            extra: { firstMessage: "", desc: "Stored description" },
            messages,
            chat: { oocLog: log() },
            triggerscript: [
                trig("manual", [
                    {
                        type: "triggerlua",
                        code: `listenEdit("editRequest", function(id, data)
                local prior = getChatData(id, 0)
                setChat(id, 0, prior .. " edited locally")
                setDescription(id, "PREVIEW DESCRIPTION")
                data[1].content = getChatData(id, 0) .. " / " .. getDescription(id)
                return data
            end)`,
                    },
                ]),
            ],
        });
        const before = await readChat(chaId);
        const characterBefore = JSON.stringify((await api(`/api/resources/characters/${chaId}`)).body);
        let wrote = false;
        const result = previewResult(
            await job(
                "preview",
                chaId,
                { oocExchangeId: "target" },
                {
                    hooks: { ...NO_GENERATION_HOOKS, scripts: ["editprocess"] },
                    answerCallback: (event) => {
                        if (!wrote) {
                            wrote = true;
                            runnerStore.applyChanges({
                                chats: [
                                    {
                                        characterId: chaId,
                                        chatId: "k",
                                        baseRevision: before.revision,
                                        ops: [{ op: "setText", id: "anchor", text: "Other writer" }],
                                    },
                                ],
                            });
                        }
                        return { outcome: "answered", value: event.payload.text };
                    },
                },
            ),
        );
        expect(wrote).toBe(true);
        expect(contents(result)).toEqual([
            { role: "user", content: "Story at anchor edited locally / Stored description" },
            ...tail,
        ]);
        const expected = structuredClone(before.data);
        expected.message[0].data = "Other writer";
        expect(JSON.stringify((await readChat(chaId)).data)).toBe(JSON.stringify(expected));
        expect(JSON.stringify((await api(`/api/resources/characters/${chaId}`)).body)).toBe(characterBefore);
    });

    it.each([false, true])(
        "keeps HypaV3 writes on the copy and excludes post-anchor summaries when assembly fails: %s",
        async (fail) => {
            const hypaV3Presets = await single("hypaV3Presets");
            await patchPreset("modelProfiles", profileId, { maxContext: 600 });
            const modules = await single("modules");
            const moduleData = modules.data ?? [];
            expect(
                (
                    await batch({
                        ops: [
                            {
                                kind: "hypaV3Presets",
                                id: "main",
                                baseRevision: hypaV3Presets.revision,
                                data: {
                                    ...hypaV3Presets.data,
                                    items: hypaV3Presets.data.items.map((item: any) =>
                                        item.id === hypaV3Presets.data.selectedId
                                            ? { ...item, settings: { ...item.settings, budgetMode: "ratio" } }
                                            : item,
                                    ),
                                },
                            },
                            {
                                kind: "modules",
                                id: "main",
                                baseRevision: modules.revision ?? null,
                                data: [...moduleData, { id: "ooc-dice", name: "Dice", mcp: { url: "internal:dice" } }],
                            },
                        ],
                    })
                ).status,
            ).toBe(200);
            try {
                const chaId = await seedCharacter({
                    name: "Ann",
                    extra: { firstMessage: "", supaMemory: true },
                    messages: [
                        ...Array.from({ length: 8 }, (_, i) => ({
                            role: i % 2 ? "char" : "user",
                            chatId: `old-${i}`,
                            data:
                                `History ${i}: ` +
                                "The party explored the forest and discussed the journey. ".repeat(12),
                        })),
                        ...messages,
                    ],
                    chat: {
                        memoryMode: "hypaV3",
                        hypaV3Data: {
                            summaries: [
                                {
                                    text: "The party explored a forest.",
                                    chatMemos: ["old-0", "old-1"],
                                    isImportant: true,
                                },
                                {
                                    text: "POST_ANCHOR_SUMMARY_SECRET",
                                    chatMemos: ["after"],
                                    isImportant: true,
                                },
                            ],
                        },
                        oocLog: log(),
                        modules: ["ooc-dice"],
                    },
                    triggerscript: fail
                        ? [
                              trig("manual", [
                                  {
                                      type: "triggerlua",
                                      code: `listenEdit("editRequest", function(id, data) return {{role="system", content=string.rep("Overfull request ", 1000)}} end)`,
                                  },
                              ]),
                          ]
                        : [],
                });
                const before = JSON.stringify(await readChat(chaId));
                const requestsBefore = bodies.length;
                const result = await job("preview", chaId, { oocExchangeId: "target" });
                expect(JSON.stringify(await readChat(chaId))).toBe(before);
                const requests = bodies.slice(requestsBefore);
                for (const request of requests) expect(request.tools ?? []).toEqual([]);
                if (fail) {
                    expect(result.terminal).toMatchObject({
                        type: "error",
                        message: expect.stringContaining("At token rechecking"),
                    });
                } else {
                    const serialized = JSON.stringify(contents(previewResult(result)));
                    expect(serialized).toContain("The party explored a forest.");
                    expect(serialized).not.toContain("POST_ANCHOR_SUMMARY_SECRET");
                    expect(serialized).not.toContain("STORY AFTER ANCHOR");
                }
            } finally {
                const current = await single("modules");
                const currentHypaV3 = await single("hypaV3Presets");
                expect(
                    (
                        await batch({
                            ops: [
                                { kind: "modules", id: "main", baseRevision: current.revision, data: moduleData },
                                {
                                    kind: "hypaV3Presets",
                                    id: "main",
                                    baseRevision: currentHypaV3.revision,
                                    data: hypaV3Presets.data,
                                },
                            ],
                        })
                    ).status,
                ).toBe(200);
            }
        },
    );

    it.each([
        {
            label: "a missing exchange",
            code: "oocExchangeGone",
            chat: { oocLog: {} },
        },
        {
            label: "a missing anchor",
            code: "oocAnchorGone",
            chat: { oocLog: log("gone") },
        },
    ])("refuses an OOC preview with $label without changing the chat", async ({ code, chat }) => {
        const chaId = await seedCharacter({
            name: "Ann",
            extra: { firstMessage: "", supaMemory: false },
            chat,
            messages: [messages[0], messages[1]],
        });
        const before = JSON.stringify(await readChat(chaId));
        const result = await job("preview", chaId, { oocExchangeId: "target" });
        expect(result.terminal).toMatchObject({ type: "error", code });
        expect(JSON.stringify(await readChat(chaId))).toBe(before);
    });

    it("refuses an OOC preview on a group chat at admission with groupArchived without changing the chat", async () => {
        const chaId = await seedCharacter({
            name: "Ann",
            type: "group",
            members: [],
            extra: { firstMessage: "" },
            chat: { oocLog: log() },
            messages,
        });
        const before = JSON.stringify(await readChat(chaId));
        const result = await job("preview", chaId, { oocExchangeId: "target" });
        expect(result.status).toBe(409);
        expect(result.body).toEqual({ error: "groupArchived" });
        expect(result.terminal).toBeUndefined();
        expect(JSON.stringify(await readChat(chaId))).toBe(before);
    });
});
