// @vitest-environment node
import { symlinkSync } from "node:fs";
import type http from "node:http";
import path from "node:path";
import { serve } from "@hono/node-server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import type { Chat } from "../../../shared/database.ts";
import type { GenerationCommand, GenerationEvent, GenerationTerminalEvent } from "../../../shared/jobs.ts";
import { allowListenerOrigin, createSigner, createTestServer, json } from "./testSupport.ts";
import { UNHURRIED_CBS, UNHURRIED_SCRIPT_WORKERS } from "./unhurriedLimits.ts";

let server: ReturnType<typeof createTestServer>;
let node: http.Server;
let base = "";
let epoch = "";
let signer: Awaited<ReturnType<typeof createSigner>>;
let bound = { presetId: "", modelPresetId: "", personaId: "" };

async function api(url: string, init: RequestInit = {}) {
    const response = await fetch(`${base}${url}`, {
        ...init,
        headers: {
            "risu-auth": await signer.jwt(),
            "x-resource-epoch": epoch,
            ...((init.headers as Record<string, string>) ?? {}),
        },
    });
    return { status: response.status, body: (await response.json()) as any };
}

beforeAll(async () => {
    server = createTestServer({
        password: "pw",
        scriptWorkerOptions: UNHURRIED_SCRIPT_WORKERS,
        cbsTimeLimits: UNHURRIED_CBS,
    });
    symlinkSync(path.resolve(import.meta.dirname, "../../../public"), path.join(server.rootDir, "public"), "dir");
    node = serve({ fetch: server.app.fetch, port: 0, hostname: "127.0.0.1" }) as http.Server;
    await new Promise<void>((resolve) => node.once("listening", resolve));
    allowListenerOrigin(node);
    server.context.attachWebSocket(node);
    base = `http://127.0.0.1:${(node.address() as { port: number }).port}`;
    signer = await createSigner();
    expect((await fetch(`${base}/api/login`, json({ password: "pw", publicKey: signer.publicJwk }))).status).toBe(200);
    epoch = (await api("/api/resources/ui")).body.epoch;
    const firstId = async (kind: string) => (await api(`/api/resources/${kind}/main`)).body.data[0].id as string;
    bound = {
        presetId: await firstId("presets"),
        modelPresetId: await firstId("modelPresets"),
        personaId: await firstId("personas"),
    };
});

afterAll(async () => {
    await server?.close();
    if (node) {
        node.closeAllConnections();
        await new Promise<void>((resolve, reject) => node.close((error) => (error ? reject(error) : resolve())));
    }
});

const luaTrigger = (code: string) => ({
    comment: "Lua interaction",
    type: "manual",
    conditions: [],
    effect: [{ type: "triggerlua", code }],
});
const formHandler = (body: string) => `onFormSubmit = async(function(id, key, meta)\n${body}\nend)`;

let nextCharacter = 0;
async function seedCharacter(options: {
    codes: string[];
    type?: "character" | "group";
    lowLevelAccess?: boolean;
    moduleCode?: string;
}) {
    const characterId = `forms-${++nextCharacter}`;
    const moduleId = `module-${characterId}`;
    const ops: Record<string, unknown>[] = [];
    if (options.moduleCode) {
        const modules = (await api("/api/resources/modules/main")).body;
        ops.push({
            kind: "modules",
            id: "main",
            baseRevision: modules.revision ?? null,
            data: [
                ...(modules.data ?? []),
                {
                    id: moduleId,
                    name: "Form module",
                    description: "",
                    lowLevelAccess: true,
                    trigger: [luaTrigger(options.moduleCode)],
                },
            ],
        });
    }
    ops.push({
        kind: "characters",
        id: characterId,
        baseRevision: null,
        data: {
            chaId: characterId,
            name: "Form character",
            type: options.type ?? "character",
            ...(options.type === "group" ? { characters: [] } : {}),
            lowLevelAccess: options.lowLevelAccess ?? false,
            triggerscript: options.codes.map(luaTrigger),
            modules: options.moduleCode ? [moduleId] : [],
        },
    });
    expect(
        (
            await api(
                "/api/resources/batch",
                json({
                    ops,
                    chats: [
                        {
                            characterId,
                            chatId: "k",
                            baseRevision: null,
                            ops: [
                                {
                                    op: "create",
                                    chat: {
                                        id: "k",
                                        name: "K",
                                        modelPresetId: bound.modelPresetId,
                                        promptPresetId: bound.presetId,
                                        bindedPersona: bound.personaId,
                                        message: [{ role: "user", data: "before submit", chatId: "m1" }],
                                    },
                                },
                            ],
                        },
                    ],
                }),
            )
        ).status,
    ).toBe(200);
    return characterId;
}

async function readChat(characterId: string) {
    const result = await api("/api/resources/read", json({ chats: [{ characterId, id: "k" }] }));
    expect(result.status).toBe(200);
    return result.body.chats[0] as { revision: string; data: Chat };
}

async function follow(
    jobId: string,
    onQuestion?: (event: Extract<GenerationEvent, { type: "question" }>) => Promise<unknown> | unknown,
) {
    const socket = new WebSocket(
        `${base.replace("http", "ws")}/api/generations/${jobId}/ws` +
            `?risu-auth=${encodeURIComponent(await signer.jwt())}&clientId=tab`,
    );
    const events: GenerationEvent[] = [];
    let finish!: (event: GenerationTerminalEvent) => void;
    let fail!: (error: Error) => void;
    const terminal = new Promise<GenerationTerminalEvent>((resolve, reject) => {
        finish = resolve;
        fail = reject;
    });
    const closed = new Promise<void>((resolve) =>
        socket.once("close", () => {
            fail(new Error("The owner socket closed without a terminal event"));
            resolve();
        }),
    );
    socket.on("error", fail);
    socket.on("message", async (data) => {
        const event = JSON.parse(String(data)) as GenerationEvent;
        events.push(event);
        if (event.type === "done" || event.type === "error") {
            finish(event);
        } else if (event.type === "question" && onQuestion) {
            try {
                const value = await onQuestion(event);
                socket.send(JSON.stringify({ type: "answer", id: event.id, outcome: "answered", value }));
            } catch (error) {
                fail(error instanceof Error ? error : new Error(String(error)));
            }
        } else if (event.type === "callback" || event.type === "question") {
            // A permission regression must fail immediately, without waiting on a channel deadline.
            fail(new Error(`Unexpected ${event.type} from a Lua form`));
        }
    });
    try {
        return { terminal: await terminal, events };
    } finally {
        socket.close();
        await closed;
    }
}

async function runCommand(
    characterId: string,
    command: GenerationCommand,
    onQuestion?: (event: Extract<GenerationEvent, { type: "question" }>) => Promise<unknown> | unknown,
) {
    const created = await api(
        "/api/generations",
        json({
            kind: "command",
            clientId: "tab",
            context: {
                characterId,
                chatId: "k",
                ...bound,
                mode: command.type,
                input: "",
                chatRevision: (await readChat(characterId)).revision,
            },
            command,
        }),
    );
    expect(created.status).toBe(200);
    return follow(created.body.jobId, onQuestion);
}

describe("Lua form command jobs", () => {
    it.each([
        { type: "button", data: "stop" },
        { type: "form", key: "stop", values: { answer: "kept" } },
    ] satisfies GenerationCommand[])(
        "$type stopChat retains earlier writes and skips later character and module handlers",
        async (command) => {
            const handlers = (body: string) => `
            onButtonClick = async(function(id, data) ${body} end)
            onFormSubmit = async(function(id, key, meta) ${body} end)
        `;
            const characterId = await seedCharacter({
                codes: [
                    handlers('addChat(id, "char", "before stop")'),
                    handlers('setChatVar(id, "kept", "yes"); addChat(id, "char", "stopping"); stopChat(id)'),
                    handlers('addChat(id, "char", "late character")'),
                ],
                moduleCode: handlers('addChat(id, "char", "late module")'),
            });
            const { terminal, events } = await runCommand(characterId, command);
            const stored = await readChat(characterId);
            expect(stored.data.message.map(({ data }) => data)).toEqual(["before submit", "before stop", "stopping"]);
            expect(stored.data.scriptstate).toMatchObject({ $kept: "yes" });
            expect(terminal).toEqual({ type: "done", epoch, revision: stored.revision });
            expect(events.filter(({ type }) => type === "done" || type === "error")).toEqual([terminal]);
        },
    );

    it("delivers the form key and JSON data to both character triggers and a module trigger", async () => {
        const record = (label: string) =>
            formHandler(`
            local data = json.decode(meta).data
            addChat(id, "char", "${label}:" .. key .. ":" .. data.answer .. ":" ..
                #data.choices .. ":[" .. data.choices[1] .. "]:" .. data.choices[2] .. ":" .. data.__proto__)
        `);
        const characterId = await seedCharacter({
            codes: [record("first"), record("second")],
            moduleCode: record("module"),
        });
        const { terminal } = await runCommand(characterId, {
            type: "form",
            key: "survey-한",
            values: { answer: "hello", choices: ["", "second"], ["__proto__"]: "kept" },
        });
        expect(terminal.type).toBe("done");
        expect((await readChat(characterId)).data.message.map(({ role, data }) => ({ role, data }))).toEqual([
            { role: "user", data: "before submit" },
            { role: "char", data: "first:survey-한:hello:2:[]:second:kept" },
            { role: "char", data: "second:survey-한:hello:2:[]:second:kept" },
            { role: "char", data: "module:survey-한:hello:2:[]:second:kept" },
        ]);
    });

    it("refuses a form in a group chat at admission with groupArchived and leaves the chat unchanged", async () => {
        const characterId = await seedCharacter({
            type: "group",
            codes: [formHandler('addChat(id, "char", "must not run")')],
        });
        const before = await readChat(characterId);
        const command: GenerationCommand = { type: "form", key: "survey", values: {} };
        const created = await api(
            "/api/generations",
            json({
                kind: "command",
                clientId: "tab",
                context: {
                    characterId,
                    chatId: "k",
                    ...bound,
                    mode: command.type,
                    input: "",
                    chatRevision: before.revision,
                },
                command,
            }),
        );
        expect(created.status).toBe(409);
        expect(created.body).toEqual({ error: "groupArchived" });
        expect(await readChat(characterId)).toEqual(before);
    });

    it("gives form handlers the same per-trigger low-level permissions as button handlers", async () => {
        const guarded = (label: string) => `
            local function record(id)
                local lore = loadLoreBooksMain(id):await()
                addChat(id, "char", "${label}:" .. type(lore))
            end
            onFormSubmit = async(function(id, key, meta) record(id) end)
            onButtonClick = async(function(id, data) record(id) end)
        `;
        const characterId = await seedCharacter({
            codes: [guarded("character")],
            lowLevelAccess: false,
            moduleCode: guarded("module"),
        });
        for (const command of [
            { type: "form", key: "survey", values: {} },
            { type: "button", data: "survey" },
        ] satisfies GenerationCommand[]) {
            const { terminal, events } = await runCommand(characterId, command);
            expect(terminal.type).toBe("done");
            expect(events.filter((event) => event.type === "callback" || event.type === "question")).toEqual([]);
        }
        expect((await readChat(characterId)).data.message.map((message) => message.data)).toEqual([
            "before submit",
            "character:nil",
            "module:string",
            "character:nil",
            "module:string",
        ]);
    });

    const interactionCommands: GenerationCommand[] = [
        { type: "button", data: "go" },
        { type: "form", key: "go", values: { ok: "1" } },
    ];

    it.each(interactionCommands)(
        "$type run keeps its read view across awaits so setFullChat refuses to overwrite external edits",
        async (command) => {
            const code = `
                local function handle(id)
                    local before = getFullChat(id)
                    alertInput(id, "pause"):await()
                    setState(id, "flag", "kept")
                    before[1].data = "stale"
                    setFullChat(id, before)
                end
                onButtonClick = async(function(id, data) handle(id) end)
                onFormSubmit = async(function(id, key, meta) handle(id) end)
            `;
            const characterId = await seedCharacter({ codes: [code] });
            const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
            try {
                const { terminal } = await runCommand(characterId, command, async () => {
                    const current = await readChat(characterId);
                    const write = await api(
                        "/api/resources/batch",
                        json({
                            chats: [
                                {
                                    characterId,
                                    chatId: "k",
                                    baseRevision: current.revision,
                                    ops: [
                                        {
                                            op: "append",
                                            anchor: { end: true },
                                            messages: [{ chatId: "ext", role: "user", data: "external append" }],
                                        },
                                    ],
                                },
                            ],
                        }),
                    );
                    expect(write.status).toBe(200);
                    return "resume";
                });
                expect(terminal.type).toBe("done");
                const stored = await readChat(characterId);
                expect(stored.data.message.map(({ data }) => data)).toEqual(["before submit", "external append"]);
                expect(stored.data.scriptstate).toMatchObject({ $__flag: '"kept"' });
                expect(warn).toHaveBeenCalledWith(expect.stringContaining("full chat replacement was refused"));
            } finally {
                warn.mockRestore();
            }
        },
    );

    it.each(interactionCommands)(
        "$type run resolves indexed setChat and removeChat against its captured view after external edits",
        async (command) => {
            const conflictCode = `
                local function handle(id)
                    alertInput(id, "pause"):await()
                    setState(id, "flag", "kept")
                    setChat(id, 0, "stale overwrite")
                end
                onButtonClick = async(function(id, data) handle(id) end)
                onFormSubmit = async(function(id, key, meta) handle(id) end)
            `;
            const conflictChar = await seedCharacter({ codes: [conflictCode] });
            const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
            try {
                const { terminal } = await runCommand(conflictChar, command, async () => {
                    const current = await readChat(conflictChar);
                    const write = await api(
                        "/api/resources/batch",
                        json({
                            chats: [
                                {
                                    characterId: conflictChar,
                                    chatId: "k",
                                    baseRevision: current.revision,
                                    ops: [{ op: "setText", id: "m1", text: "external edit" }],
                                },
                            ],
                        }),
                    );
                    expect(write.status).toBe(200);
                    return "resume";
                });
                expect(terminal.type).toBe("done");
                const stored = await readChat(conflictChar);
                expect(stored.data.message.map(({ data }) => data)).toEqual(["external edit"]);
                expect(stored.data.scriptstate).toMatchObject({ $__flag: '"kept"' });
                expect(warn).toHaveBeenCalledWith(expect.stringContaining("refused"));
            } finally {
                warn.mockRestore();
            }

            const prependCode = `
                local function handle(id)
                    alertInput(id, "pause"):await()
                    setState(id, "flag", "kept")
                    removeChat(id, 0)
                end
                onButtonClick = async(function(id, data) handle(id) end)
                onFormSubmit = async(function(id, key, meta) handle(id) end)
            `;
            const prependChar = await seedCharacter({ codes: [prependCode] });
            const { terminal: prependTerminal } = await runCommand(prependChar, command, async () => {
                const current = await readChat(prependChar);
                const write = await api(
                    "/api/resources/batch",
                    json({
                        chats: [
                            {
                                characterId: prependChar,
                                chatId: "k",
                                baseRevision: current.revision,
                                ops: [
                                    {
                                        op: "append",
                                        anchor: { start: true },
                                        messages: [{ chatId: "front", role: "user", data: "prepended" }],
                                    },
                                ],
                            },
                        ],
                    }),
                );
                expect(write.status).toBe(200);
                return "resume";
            });
            expect(prependTerminal.type).toBe("done");
            const prependStored = await readChat(prependChar);
            expect(prependStored.data.message.map(({ data }) => data)).toEqual(["prepended"]);
            expect(prependStored.data.scriptstate).toMatchObject({ $__flag: '"kept"' });
        },
    );

    it.each(interactionCommands)(
        "$type run accepts own setFullChat without external edits and gives each trigger a fresh read view",
        async (command) => {
            const singleCode = `
                local function handle(id)
                    local before = getFullChat(id)
                    setState(id, "flag", "ok")
                    before[1].data = "updated"
                    setFullChat(id, before)
                end
                onButtonClick = async(function(id, data) handle(id) end)
                onFormSubmit = async(function(id, key, meta) handle(id) end)
            `;
            const singleChar = await seedCharacter({ codes: [singleCode] });
            const { terminal: singleTerminal } = await runCommand(singleChar, command);
            expect(singleTerminal.type).toBe("done");
            const singleStored = await readChat(singleChar);
            expect(singleStored.data.message.map(({ data }) => data)).toEqual(["updated"]);
            expect(singleStored.data.scriptstate).toMatchObject({ $__flag: '"ok"' });

            const firstCode = `
                local function handle(id) addChat(id, "char", "from first") end
                onButtonClick = async(function(id, data) handle(id) end)
                onFormSubmit = async(function(id, key, meta) handle(id) end)
            `;
            const secondCode = `
                local function handle(id) addChat(id, "char", "len:" .. tostring(getChatLength(id))) end
                onButtonClick = async(function(id, data) handle(id) end)
                onFormSubmit = async(function(id, key, meta) handle(id) end)
            `;
            const multiChar = await seedCharacter({ codes: [firstCode, secondCode] });
            const { terminal: multiTerminal } = await runCommand(multiChar, command);
            expect(multiTerminal.type).toBe("done");
            expect((await readChat(multiChar)).data.message.map(({ data }) => data)).toEqual([
                "before submit",
                "from first",
                "len:2",
            ]);
        },
    );
});
