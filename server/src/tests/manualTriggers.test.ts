// @vitest-environment node
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { serve } from "@hono/node-server";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import type { Chat } from "../../../shared/database.ts";
import { extractCardSnapshot } from "../../../shared/characterVersions.ts";
import * as localModels from "../prompt/transformers.ts";
import { followCommandSocket, type CommandResponders } from "./commandSocket.ts";
import { allowListenerOrigin, createSigner, createTestServer, json, setCharacterVersions } from "./testSupport.ts";
import { observeTriggerWait } from "./triggerWait.ts";
import { UNHURRIED_CBS, UNHURRIED_SCRIPT_WORKERS } from "./unhurriedLimits.ts";

// A manual trigger as a server `command` job end to end on a real listening server with the default
// runner (`server/src/jobs/commandRunner.ts` `runManualTrigger`), the trigger runtime, the command
// executor, the final applier, the real worker pool (regex tasks and `triggerlua`), the production
// bindings in working-copy mode, and the job channel over the owner socket. The route's manual
// command and `triggerId` validation; the group chat refusal at admission; a trigger's variables, control flow, chat
// edits, notices, and the stored result (CBS reading the immediate writes and `{{trigger_id}}`);
// questions answered in order and one not answered ending the job with the immediate writes kept;
// `v2Command` with a nested `/trigger`; the six regex sites through the worker and an invalid
// pattern ending the job; an abort during `v2Wait` applying nothing; the persona write to the
// effective persona and its getter; Lua on the working copy with a native getter reading
// its `setDescription`; a Lua load failure versus a handler error; and the effect limit ending the
// job. The runtime's effect switch is pinned in `triggerRuntime.test.ts`, the applier in
// `chatResult.test.ts`, the executor in `commandExecutor.test.ts`.

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");
const SLOW = 60_000;

let rootDir = "";
let server: ReturnType<typeof createTestServer>;
let transformers: localModels.TransformersService;
let node: http.Server;
let base = "";
let epoch = "";
let signer: Awaited<ReturnType<typeof createSigner>>;
let presetId = "";
let modelPresetId = "";
let defaultPersonaId = "";
let defaultPersonaPrompt = "";

async function api(url: string, init: RequestInit = {}) {
    const res = await fetch(`${base}${url}`, {
        ...init,
        headers: {
            "risu-auth": await signer.jwt(),
            "x-resource-epoch": epoch,
            "content-type": "application/json",
            ...((init.headers as Record<string, string>) ?? {}),
        },
    });
    let body: any = null;
    try {
        body = await res.json();
    } catch {}
    return { status: res.status, body };
}
const single = async (kind: string) => (await api(`/api/resources/${kind}/main`)).body;

beforeAll(async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    rootDir = mkdtempSync(path.join(os.tmpdir(), "risu-manual-triggers-"));
    mkdirSync(path.join(rootDir, "dist"));
    writeFileSync(path.join(rootDir, "dist", "index.html"), "<!doctype html><html><head></head><body></body></html>");
    symlinkSync(path.join(REPO_ROOT, "public"), path.join(rootDir, "public"), "dir");
    cpSync(path.join(REPO_ROOT, "version.json"), path.join(rootDir, "version.json"));
    mkdirSync(path.join(rootDir, "save", "server"), { recursive: true });
    writeFileSync(path.join(rootDir, "save", "server", "password"), "pw");
    const createdModels = vi.spyOn(localModels, "createTransformers");
    try {
        server = createTestServer({
            rootDir,
            scriptWorkerOptions: UNHURRIED_SCRIPT_WORKERS,
            cbsTimeLimits: UNHURRIED_CBS,
        });
        transformers = createdModels.mock.results[0].value;
    } finally {
        createdModels.mockRestore();
    }
    node = serve({ fetch: server.app.fetch, port: 0, hostname: "127.0.0.1" }) as http.Server;
    await new Promise<void>((resolve) => node.once("listening", () => resolve()));
    allowListenerOrigin(node);
    server.context.attachWebSocket(node);
    base = `http://127.0.0.1:${(node.address() as { port: number }).port}`;
    signer = await createSigner();
    await fetch(`${base}/api/login`, json({ password: "pw", publicKey: signer.publicJwk }));
    epoch = (
        (await (
            await fetch(`${base}/api/resources/ui`, { headers: { "risu-auth": await signer.jwt() } })
        ).json()) as any
    ).epoch;
    const presets = await single("presets");
    const personas = await single("personas");
    presetId = presets.data[0].id;
    modelPresetId = (await single("modelPresets")).data[0].id;
    defaultPersonaId = personas.data[0].id;
    defaultPersonaPrompt = personas.data[0].personaPrompt ?? "";
    const seeded = await api("/api/resources/batch", {
        method: "POST",
        body: JSON.stringify({
            ops: [
                {
                    kind: "personas",
                    id: "main",
                    baseRevision: personas.revision,
                    data: [...personas.data, { id: "bound", name: "Bound", personaPrompt: "bound prompt" }],
                },
            ],
        }),
    });
    expect(seeded.status).toBe(200);
}, SLOW);

afterAll(async () => {
    await server?.close();
    node?.closeAllConnections();
    await new Promise((resolve) => node?.close(resolve));
    rmSync(rootDir, { recursive: true, force: true });
    vi.restoreAllMocks();
});

const v = (value: string) => ({ value, valueType: "value" });
const ef = (type: string, fields: Record<string, unknown> = {}, indent = 0) => ({ type, indent, ...fields });
const setVar = (name: string, operator: string, value: string, indent = 0) =>
    ef("v2SetVar", { var: name, operator, ...v(value) }, indent);
const say = (role: "user" | "char", value: string, indent = 0) => ef("v2Impersonate", { role, ...v(value) }, indent);
const trig = (comment: string, effect: unknown[], extra: Record<string, unknown> = {}) => ({
    comment,
    type: "manual",
    conditions: [],
    effect,
    ...extra,
});

let seeded = 0;
/** A character with triggers and its chat `k` (`[char greeting, user second]`). */
async function seedCharacter(options: {
    triggers: unknown[];
    type?: "character" | "group";
    lowLevelAccess?: boolean;
    bindPersona?: boolean;
    chat?: Partial<Chat>;
}) {
    const chaId = `trig-${++seeded}`;
    const res = await api("/api/resources/batch", {
        method: "POST",
        body: JSON.stringify({
            ops: [
                {
                    kind: "characters",
                    id: chaId,
                    baseRevision: null,
                    data: {
                        chaId,
                        name: "Trig",
                        type: options.type ?? "character",
                        firstMessage: "hello",
                        desc: "",
                        lowLevelAccess: options.lowLevelAccess ?? true,
                        defaultVariables: "dv=7",
                        globalLore: [
                            {
                                key: "k1",
                                comment: "l1",
                                content: "lore1",
                                mode: "normal",
                                insertorder: 100,
                                alwaysActive: false,
                                secondkey: "",
                                selective: false,
                            },
                        ],
                        triggerscript: options.triggers,
                        ...(options.type === "group" ? { characters: [] } : {}),
                    },
                },
            ],
            chats: [
                {
                    characterId: chaId,
                    chatId: "k",
                    baseRevision: null,
                    ops: [
                        {
                            op: "create",
                            chat: {
                                id: "k",
                                name: "K",
                                // The binding the jobs send: a job runs on its chat's binding.
                                modelPresetId,
                                promptPresetId: presetId,
                                bindedPersona: options.bindPersona ? "bound" : defaultPersonaId,
                                message: [
                                    { role: "char", data: "greeting", chatId: "m1" },
                                    { role: "user", data: "second", chatId: "m2" },
                                ],
                                ...options.chat,
                            },
                        },
                    ],
                },
            ],
        }),
    });
    expect(res.status).toBe(200);
    return chaId;
}

const readChat = async (chaId: string) =>
    (
        await api("/api/resources/read", {
            method: "POST",
            body: JSON.stringify({ chats: [{ characterId: chaId, id: "k" }] }),
        })
    ).body.chats[0] as { revision: string; data: any };
const readCharacter = async (chaId: string) => (await api(`/api/resources/characters/${chaId}`)).body;
const texts = (chat: { data: any }) => chat.data.message.map((m: any) => `${m.role}:${m.data}`);

const context = async (chaId: string, extra: Record<string, unknown> = {}) => ({
    characterId: chaId,
    chatId: "k",
    presetId,
    modelPresetId,
    personaId: defaultPersonaId,
    selectedPersonaId: defaultPersonaId,
    input: "",
    chatRevision: (await readChat(chaId)).revision,
    ...extra,
});
const createJob = (body: Record<string, unknown>) =>
    api("/api/generations", { method: "POST", body: JSON.stringify(body) });

let attach = 0;
async function follow(jobId: string, responders: CommandResponders = {}) {
    const url =
        `${base.replace("http", "ws")}/api/generations/${jobId}/ws` +
        `?risu-auth=${encodeURIComponent(await signer.jwt())}&clientId=tab&attach=${++attach}`;
    return followCommandSocket(url, responders);
}

async function runManual(
    chaId: string,
    name: string,
    options: {
        triggerId?: string;
        bound?: boolean;
        question?: CommandResponders["question"];
    } = {},
) {
    const created = await createJob({
        kind: "command",
        clientId: "tab",
        context: await context(chaId, {
            ...(options.triggerId ? { triggerId: options.triggerId } : {}),
            ...(options.bound ? { personaId: "bound" } : {}),
        }),
        command: { type: "manual", name },
    });
    expect(created.status).toBe(200);
    const jobId = created.body.jobId as string;
    return { jobId, ...(await follow(jobId, options)) };
}
const notices = (events: any[], kind: string) =>
    events.filter((event) => event.type === "notice" && event.kind === kind);

describe("the route", () => {
    it("preserves local model queue-full and queue-wait statuses when a manual trigger fails", async () => {
        // The refusal comes from the model process boundary; no inference or queue-wait clock runs.
        vi.useFakeTimers({ toFake: ["Date", "performance", "setTimeout", "clearTimeout"] });
        const embeddings = vi.spyOn(transformers, "runEmbedding");
        try {
            const chaId = await seedCharacter({
                triggers: [
                    trig("similarity", [
                        ef("v2CheckSimilarity", {
                            sourceType: "value",
                            source: "query",
                            ...v("candidate"),
                            outputVar: "similar",
                        }),
                    ]),
                ],
            });
            for (const [error, status] of [
                [new localModels.TransformersQueueFullError(), 429],
                [new localModels.TransformersQueueWaitError(), 503],
            ] as const) {
                embeddings.mockRejectedValue(error);
                const { terminal } = await runManual(chaId, "similarity");
                expect.soft(terminal, error.name).toMatchObject({ type: "error", status });
            }
        } finally {
            embeddings.mockRestore();
            vi.useRealTimers();
        }
    });

    it("accepts a manual command with a free-text trigger id, and refuses a bad shape, an over-long name, or an empty or over-long trigger id", async () => {
        const chaId = await seedCharacter({ triggers: [trig("go", [say("char", "id={{trigger_id}}")])] });
        for (const [body, message] of [
            [{ command: { type: "manual" } }, /button.*manual/],
            [{ command: { type: "manual", name: "x".repeat(5000) } }, /command\.name.*4096/],
            [{ command: { type: "manual", name: "go" }, context: { triggerId: "" } }, /triggerId.*nonempty/],
            [{ command: { type: "manual", name: "go" }, context: { triggerId: "y".repeat(5000) } }, /triggerId.*4096/],
        ] as [Record<string, any>, RegExp][]) {
            const res = await createJob({
                kind: "command",
                clientId: "tab",
                ...body,
                context: await context(chaId, body.context ?? {}),
            });
            expect(res.status, JSON.stringify(body)).toBe(400);
            expect(res.body.error).toMatch(message);
        }
        const { terminal } = await runManual(chaId, "go", { triggerId: "btn one! (not an id)" });
        expect(terminal?.type).toBe("done");
        expect(texts(await readChat(chaId)).at(-1)).toBe("char:id=btn one! (not an id)");
    });

    it("refuses a manual trigger in a group chat at admission with groupArchived and leaves the chat unchanged", async () => {
        const chaId = await seedCharacter({ triggers: [trig("go", [say("char", "ran")])], type: "group" });
        const created = await createJob({
            kind: "command",
            clientId: "tab",
            context: await context(chaId),
            command: { type: "manual", name: "go" },
        });
        expect(created.status).toBe(409);
        expect(created.body).toEqual({ error: "groupArchived" });
        expect(texts(await readChat(chaId))).toEqual(["char:greeting", "user:second"]);
    });
});

describe("a manual trigger job", () => {
    it.each(["Lua", "native trigger"])(
        "refuses %s card writes on a pinned chat while preserving chat-local writes",
        async (writer) => {
            vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
            onTestFinished(() => {
                vi.useRealTimers();
            });
            const effect =
                writer === "Lua"
                    ? [
                          {
                              type: "triggerlua",
                              code: `
            function guarded(id)
                setName(id, "forbidden name")
                setDescription(id, "forbidden description")
                setCharacterFirstMessage(id, "forbidden greeting")
                setChatVar(id, "allowed", "yes")
                upsertLocalLoreBook(id, "Local", "Allowed lore", {})
            end
        `,
                          },
                      ]
                    : [
                          ef("v2SetCharacterDesc", v("forbidden description")),
                          ef("v2CreateLorebook", {
                              name: "Forbidden",
                              nameType: "value",
                              key: "",
                              keyType: "value",
                              content: "forbidden lore",
                              contentType: "value",
                              insertOrder: "100",
                              insertOrderType: "value",
                          }),
                          setVar("allowed", "=", "yes"),
                          ef("v2SetAuthorNote", v("Allowed note")),
                      ];
            const chaId = await seedCharacter({ triggers: [trig("guarded", effect)] });
            const versionId = `${chaId}-v1`;
            setCharacterVersions(server.savePath, chaId, [
                { id: versionId, label: "v1", characterVersion: "1", createdAt: 1 },
            ]);
            const head = await readCharacter(chaId);
            const saved = await api("/api/resources/batch", {
                method: "POST",
                body: JSON.stringify({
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
                                name: "Head name",
                                desc: "Head description",
                                firstMessage: "Head greeting",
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
                }),
            });
            expect(saved.status, JSON.stringify(saved.body)).toBe(200);
            const before = await readCharacter(chaId);
            const snapshot = (await api(`/api/resources/characterVersions/${versionId}`)).body;
            const { terminal } = await runManual(chaId, "guarded");
            expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
            expect(extractCardSnapshot((await readCharacter(chaId)).data)).toEqual(extractCardSnapshot(before.data));
            expect((await api(`/api/resources/characterVersions/${versionId}`)).body).toEqual(snapshot);
            const chat = (await readChat(chaId)).data;
            expect(chat.scriptstate.$allowed).toBe("yes");
            if (writer === "Lua")
                expect(chat.localLore).toEqual([
                    expect.objectContaining({ comment: "Local", content: "Allowed lore" }),
                ]);
            else expect(chat.note).toBe("Allowed note");
        },
    );

    it(
        "runs variables, control flow, and chat edits on a copy, writes the variables and note as it goes (CBS reads them), applies the copy, and notifies once",
        async () => {
            const chaId = await seedCharacter({
                triggers: [
                    trig("basic", [
                        setVar("x", "=", "5"),
                        setVar("x", "+=", "2"),
                        ef("v2If", { condition: "=", targetType: "value", target: "7", source: "x" }),
                        say("char", "x is {{getvar::x}}", 1),
                        ef("v2EndIndent", {}, 1),
                        ef("v2LoopNTimes", v("3")),
                        setVar("n", "+=", "1", 1),
                        ef("v2EndIndent", { endOfLoop: true }, 1),
                        ef("v2ModifyChat", { index: "0", indexType: "value", ...v("modified") }),
                        ef("v2ShowAlert", v("done {{getvar::n}} dv={{getvar::dv}}")),
                        ef("v2SetAuthorNote", v("note!")),
                        ef("v2CreateLorebook", {
                            name: "L2",
                            nameType: "value",
                            key: "k2",
                            keyType: "value",
                            content: "lore2",
                            contentType: "value",
                            insertOrder: "5",
                            insertOrderType: "value",
                        }),
                        ef("v2SetCharacterDesc", v("desc1")),
                        ef("v2GetCharacterDesc", { outputVar: "d" }),
                        say("user", "desc={{getvar::d}} trig={{trigger_id}}"),
                        ef("v2UpdateChatAt", { index: 0 }),
                    ]),
                    trig("other", [say("char", "not this one")]),
                ],
            });
            const { events, terminal } = await runManual(chaId, "basic", { triggerId: "tid-1" });
            expect(terminal?.type).toBe("done");
            const chat = await readChat(chaId);
            expect(texts(chat)).toEqual(["char:modified", "user:second", "char:x is 7", "user:desc=desc1 trig=tid-1"]);
            expect(chat.data).toMatchObject({ note: "note!", scriptstate: { $x: "7", $n: "3", $d: "desc1" } });
            expect(notices(events, "alertNormal").map((event) => event.payload.message)).toEqual(["done 3 dv=7"]);
            expect(notices(events, "updateGUI")).toHaveLength(1);
            expect(notices(events, "reloadChat").map((event) => event.payload)).toEqual([
                { chaId, chatId: "k", messageId: "m1" },
            ]);
            const character = (await readCharacter(chaId)).data;
            expect(character.desc).toBe("desc1");
            expect(character.globalLore.map((lore: any) => lore.comment)).toEqual(["l1", "L2"]);
            expect(character.triggerscript).toHaveLength(2);
            // The done terminal names the chat's revision after the final write.
            expect(terminal).toMatchObject({ revision: chat.revision });
        },
        SLOW,
    );

    it(
        "asks questions in order and keeps the writes visible when the owner cancels the first question",
        async () => {
            const ask = trig("ask", [
                setVar("before", "=", "1"),
                ef("v2GetAlertInput", { display: "Name?", displayType: "value", outputVar: "name" }),
                ef("v2GetAlertSelect", {
                    display: "Pick",
                    displayType: "value",
                    ...v("a|b"),
                    outputVar: "sel",
                }),
                say("char", "hi {{getvar::name}} {{getvar::sel}}"),
            ]);
            const chaId = await seedCharacter({ triggers: [ask] });
            const answered = await runManual(chaId, "ask", {
                question: (event) => ({ outcome: "answered", value: event.kind === "alertInput" ? "Ada" : "b" }),
            });
            expect(answered.terminal?.type).toBe("done");
            expect(
                answered.events
                    .filter((event) => event.type === "question")
                    .map((event) => [event.kind, event.payload]),
            ).toEqual([
                ["alertInput", { message: "Name?" }],
                ["alertSelect", { options: ["a", "b"], display: "Pick" }],
            ]);
            expect(texts(await readChat(chaId)).at(-1)).toBe("char:hi Ada b");

            const cancelledId = await seedCharacter({ triggers: [ask] });
            const unanswered = await runManual(cancelledId, "ask", {
                question: async (event) => {
                    expect(event.kind).toBe("alertInput");
                    expect((await readChat(cancelledId)).data.scriptstate?.$before).toBe("1");
                    return { outcome: "cancelled" };
                },
            });
            expect(unanswered.terminal).toMatchObject({
                type: "error",
                message: /Trigger: .*alertInput question ended: cancelled/,
                // A command job's trigger failure is the script's.
                stage: "script",
            });
            const chat = await readChat(cancelledId);
            expect(texts(chat)).toEqual(["char:greeting", "user:second"]);
            expect(chat.data.scriptstate.$before).toBe("1");
        },
        SLOW,
    );

    it(
        "runs v2Command through the executor on the job's chat, including a nested `/trigger`",
        async () => {
            const chaId = await seedCharacter({
                triggers: [
                    trig("cmd", [
                        ef(
                            "v2Command",
                            v("/send hello|/sendas world|/setvar key=cv 9|/trigger nested|/echo {{getvar::cv}}"),
                        ),
                        say("char", "outer done"),
                    ]),
                    trig("nested", [say("char", "from nested")]),
                ],
            });
            const { events, terminal } = await runManual(chaId, "cmd");
            expect(terminal?.type).toBe("done");
            const chat = await readChat(chaId);
            // The outer copy follows the command's writes, so its later append follows those messages.
            expect(texts(chat)).toEqual([
                "char:greeting",
                "user:second",
                "user:hello",
                "char:world",
                "char:from nested",
                "char:outer done",
            ]);
            expect(chat.data.scriptstate.$cv).toBe("9");
            expect(notices(events, "alertNormal").map((event) => event.payload.message)).toEqual(["null"]); // The trigger's CBS pass resolved `{{getvar::cv}}` before the commands ran, as in the tab.
        },
        SLOW,
    );

    it(
        "runs the six regex sites in the worker; an invalid pattern the tab would throw on ends the job with a trigger error",
        async () => {
            const chaId = await seedCharacter({
                triggers: [
                    trig("regex", [
                        ef("v2ExtractRegex", {
                            ...v("abc123"),
                            regex: "([a-z]+)(\\d+)",
                            regexType: "value",
                            flags: "",
                            flagsType: "value",
                            result: "$2-$1",
                            resultType: "value",
                            outputVar: "ex",
                        }),
                        ef("v2ReplaceString", {
                            source: "a1b2",
                            sourceType: "value",
                            regex: "(\\d)",
                            regexType: "value",
                            result: "[$1]",
                            resultType: "value",
                            replacement: "",
                            replacementType: "value",
                            flags: "g",
                            flagsType: "value",
                            outputVar: "rp",
                        }),
                        ef("v2RegexTest", {
                            ...v("x"),
                            regex: "(",
                            regexType: "value",
                            flags: "",
                            flagsType: "value",
                            outputVar: "rt",
                        }),
                        ef("v2SplitString", {
                            source: "a, b,c",
                            sourceType: "value",
                            delimiter: "/,\\s*/",
                            delimiterType: "regex",
                            outputVar: "sp",
                        }),
                        ef("v2GetLorebookByName", { name: "^l", nameType: "value", outputVar: "lb" }),
                        ef("v2QuickSearchChat", {
                            ...v("^greeting"),
                            depth: "2",
                            depthType: "value",
                            condition: "regex",
                            outputVar: "qs",
                        }),
                        say(
                            "char",
                            "ex={{getvar::ex}} rp={{getvar::rp}} rt={{getvar::rt}} sp={{getvar::sp}} lb={{getvar::lb}} qs={{getvar::qs}}",
                        ),
                    ]),
                    trig("bad", [
                        setVar("kept", "=", "1"),
                        ef("v2ExtractRegex", {
                            ...v("x"),
                            regex: "(",
                            regexType: "value",
                            flags: "",
                            flagsType: "value",
                            result: "",
                            resultType: "value",
                            outputVar: "o",
                        }),
                        say("char", "never"),
                    ]),
                ],
            });
            // Every site's pattern reaches the pool (`scriptWorkers.regex`), the invalid ones included:
            // none is compiled on the main thread.
            const regexes = vi.spyOn(server.context.scriptWorkers, "regex");
            const sites = () => [...new Set(regexes.mock.calls.map(([op]) => `${op.op} /${op.pattern}/${op.flags}`))];
            try {
                expect((await runManual(chaId, "regex")).terminal?.type).toBe("done");
                expect(texts(await readChat(chaId)).at(-1)).toBe(
                    'char:ex=123-abc rp=a[1]b[2] rt=0 sp=["a","b","c"] lb=[0] qs=1',
                );
                expect(sites()).toEqual([
                    "exec /([a-z]+)(\\d+)/",
                    "matches /(\\d)/g",
                    "test /(/",
                    "split /,\\s*/",
                    "test /^l/i",
                    "test /^greeting/",
                ]);
                regexes.mockClear();
                const bad = await runManual(chaId, "bad");
                expect(bad.terminal).toMatchObject({
                    type: "error",
                    status: 500,
                    message: /^Trigger: .*Invalid regular expression/,
                });
                expect(sites()).toEqual(["exec /(/"]);
            } finally {
                regexes.mockRestore();
            }
            const chat = await readChat(chaId);
            expect(texts(chat)).not.toContain("char:never");
            expect(chat.data.scriptstate.$kept).toBe("1");
        },
        SLOW,
    );

    it(
        "ends at once with `aborted` when the job is cancelled during v2Wait, applying nothing",
        async () => {
            const seconds = 37;
            const chaId = await seedCharacter({
                triggers: [trig("wait", [ef("v2Wait", v(String(seconds))), say("char", "never")])],
            });
            const wait = observeTriggerWait(seconds);
            const created = await createJob({
                kind: "command",
                clientId: "tab",
                context: await context(chaId),
                command: { type: "manual", name: "wait" },
            });
            expect(created.status).toBe(200);
            const jobId = created.body.jobId;
            const following = follow(jobId);
            await wait.entered(following);
            const stopped = await api(`/api/generations/${jobId}?clientId=tab`, { method: "DELETE" });
            expect(stopped).toMatchObject({ status: 200, body: { aborted: true } });
            expect(wait.cancelled(), "Aborting v2Wait should clear its sleep timer").toBe(true);
            const { terminal } = await following;
            expect(terminal).toMatchObject({ type: "error", reason: "aborted" });
            expect(texts(await readChat(chaId))).toEqual(["char:greeting", "user:second"]);
        },
        SLOW,
    );

    it(
        "writes the persona description to the job's (bound) persona, and the getter reads that persona's prompt as stored then",
        async () => {
            const chaId = await seedCharacter({
                triggers: [
                    trig("persona", [
                        ef("v2SetPersonaDesc", v("pp")),
                        ef("v2GetPersonaDesc", { outputVar: "pd" }),
                        say("char", "pd=[{{getvar::pd}}]"),
                    ]),
                ],
                bindPersona: true,
            });
            const { terminal } = await runManual(chaId, "persona", { bound: true });
            expect(terminal?.type).toBe("done");
            const personas = (await single("personas")).data;
            expect(personas.find((persona: any) => persona.id === "bound").personaPrompt).toBe("pp");
            expect(personas.find((persona: any) => persona.id === defaultPersonaId).personaPrompt ?? "").toBe(
                defaultPersonaPrompt,
            );
            // The job has one persona, the chat's bound one: the getter reads its prompt, not the tab's
            // selected persona's, and sees the trigger's own write.
            expect(texts(await readChat(chaId)).at(-1)).toBe("char:pd=[pp]");
        },
        SLOW,
    );

    it(
        "runs triggerlua on the working copy: Lua's chat edits, variables, and local lore land with the copy, and a native getter reads its setDescription",
        async () => {
            const code = `
                function luaT(id)
                    setDescription(id, "lua desc")
                    addChat(id, "char", "lua added " .. getChatVar(id, "dv"))
                    setChatVar(id, "lv", "1")
                    setChat(id, 0, "lua edited first")
                    upsertLocalLoreBook(id, "LL", "local content", {})
                end
            `;
            const chaId = await seedCharacter({
                triggers: [
                    trig("luaT", [
                        { type: "triggerlua", code },
                        ef("v2GetCharacterDesc", { outputVar: "d" }),
                        say("user", "after lua: {{getvar::d}} lv={{getvar::lv}}"),
                    ]),
                ],
            });
            const { terminal } = await runManual(chaId, "luaT");
            expect(terminal?.type).toBe("done");
            const chat = await readChat(chaId);
            expect(texts(chat)).toEqual([
                "char:lua edited first",
                "user:second",
                "char:lua added 7",
                "user:after lua: lua desc lv=1",
            ]);
            expect(chat.data.localLore.map((lore: any) => lore.comment)).toEqual(["LL"]);
            expect(chat.data.scriptstate).toMatchObject({ $lv: "1", $d: "lua desc" });
            expect((await readCharacter(chaId)).data.desc).toBe("lua desc");
        },
        SLOW,
    );

    it("removes the message a Lua script counts back to, and none when the chat is shorter", async () => {
        const left = async (index: string, message: string[]) => {
            const chaId = await seedCharacter({
                triggers: [
                    trig("cut", [{ type: "triggerlua", code: `function cut(id) removeChat(id, ${index}) end` }]),
                ],
                chat: { message: message.map((data) => ({ role: "user", data, chatId: data })) },
            });
            expect((await runManual(chaId, "cut")).terminal?.type).toBe("done");
            return (await readChat(chaId)).data.message.map((m: any) => m.data);
        };
        expect(await left("-2", ["just sent"])).toEqual(["just sent"]);
        expect(await left("-2", ["a", "b", "c"])).toEqual(["a", "c"]);
        expect(await left("3", ["a", "b", "c"])).toEqual(["a", "b", "c"]);
        expect(await left("nil", ["a", "b", "c"])).toEqual(["b", "c"]);
    });

    it(
        "ends the job on a Lua load failure, but logs a handler's own error and runs the trigger's next effect",
        async () => {
            const broken = await seedCharacter({
                triggers: [trig("x", [{ type: "triggerlua", code: "this is not lua" }])],
            });
            expect((await runManual(broken, "x")).terminal).toMatchObject({ type: "error", message: /^Lua: / });
            const throwing = await seedCharacter({
                triggers: [
                    trig("x", [
                        { type: "triggerlua", code: `function x(id) error("boom") end` },
                        say("char", "after the error"),
                    ]),
                ],
            });
            expect((await runManual(throwing, "x")).terminal?.type).toBe("done");
            expect(texts(await readChat(throwing)).at(-1)).toBe("char:after the error");
        },
        SLOW,
    );

    it(
        "ends the job with an error past the effect limit (the tab would loop forever)",
        { tags: ["slow"], timeout: SLOW },
        async () => {
            const chaId = await seedCharacter({
                triggers: [
                    trig("cap", [
                        ef("v2Loop"),
                        setVar("spin", "+=", "1", 1),
                        ef("v2EndIndent", { endOfLoop: true }, 1),
                    ]),
                ],
            });
            const { terminal } = await runManual(chaId, "cap");
            expect(terminal).toMatchObject({
                type: "error",
                status: 500,
                message: /^Trigger: more than 100000 trigger effects/,
                stage: "script",
            });
        },
    );
});

describe("texts a person edits while a script waits for an answer", () => {
    const ask = ef("v2GetAlertInput", { display: "wait", displayType: "value", outputVar: "answer" });
    /** Saves every text a trigger can read and write back, as another tab does. */
    async function editTexts(chaId: string, value: string) {
        const card = await readCharacter(chaId);
        const personas = await single("personas");
        const saved = await api("/api/resources/batch", {
            method: "POST",
            body: JSON.stringify({
                ops: [
                    {
                        kind: "characters",
                        id: chaId,
                        baseRevision: card.revision,
                        data: { ...card.data, desc: value, replaceGlobalNote: value },
                    },
                    {
                        kind: "personas",
                        id: "main",
                        baseRevision: personas.revision,
                        data: personas.data.map((persona: any) =>
                            persona.id === "bound" ? { ...persona, personaPrompt: value } : persona,
                        ),
                    },
                ],
                chats: [
                    {
                        characterId: chaId,
                        chatId: "k",
                        baseRevision: (await readChat(chaId)).revision,
                        ops: [{ op: "meta", set: { note: value } }],
                    },
                ],
            }),
        });
        expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    }
    async function readTexts(chaId: string) {
        const { desc, replaceGlobalNote } = (await readCharacter(chaId)).data;
        const persona = (await single("personas")).data.find((entry: any) => entry.id === "bound").personaPrompt;
        return { desc, replaceGlobalNote, persona, note: (await readChat(chaId)).data.note };
    }
    /** Runs `effects` on the texts "before", saving "edited" while the script waits for its answer. */
    async function runWithEdit(effects: unknown[]) {
        const chaId = await seedCharacter({ triggers: [trig("wait", effects)], bindPersona: true });
        await editTexts(chaId, "before");
        const { terminal, events } = await runManual(chaId, "wait", {
            bound: true,
            question: async () => {
                await editTexts(chaId, "edited");
                return { outcome: "answered", value: "go on" };
            },
        });
        expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
        expect(events.filter((event) => event.type === "question")).toHaveLength(1);
        return readTexts(chaId);
    }
    const edited = { desc: "edited", replaceGlobalNote: "edited", persona: "edited", note: "edited" };

    it("keeps the edits of texts a trigger has read, and still lets it set the ones it has not", async () => {
        const fields = ["CharacterDesc", "ReplaceGlobalNote", "PersonaDesc", "AuthorNote"];
        const reads = fields.map((field) => ef(`v2Get${field}`, { outputVar: field }));
        const appends = fields.map((field) => ef(`v2Set${field}`, v(`{{getvar::${field}}} [mark]`)));
        expect(await runWithEdit([...reads, ask, ...appends])).toEqual(edited);
        const resets = fields.map((field) => ef(`v2Set${field}`, v("reset")));
        expect(await runWithEdit([ask, ...resets])).toEqual({
            desc: "reset",
            replaceGlobalNote: "reset",
            persona: "reset",
            note: "reset",
        });
    });

    it("counts a macro in an effect's text as a read", async () => {
        const texts = await runWithEdit([
            setVar("desc", "=", "{{description}}"),
            setVar("note", "=", "{{authornote}}"),
            ask,
            ef("v2SetCharacterDesc", v("{{getvar::desc}} [mark]")),
            ef("v2SetAuthorNote", v("{{getvar::note}} [mark]")),
        ]);
        expect(texts).toEqual(edited);
    });

    const luaRead = (read: string) => ({
        type: "triggerlua",
        code: `function wait(id) setChatVar(id, "persona", ${read}) end`,
    });
    it.each([
        ["{{persona}} in an effect", setVar("persona", "=", "{{persona}}")],
        ["{{persona}} in Lua", luaRead(`cbs("{{persona}}")`)],
        ["Lua's getPersonaDescription", luaRead("getPersonaDescription(id)")],
    ])("reads the prompt of the chat's own persona as stored, and counts it as read, with %s", async (_with, read) => {
        const append = ef("v2SetPersonaDesc", v("{{getvar::persona}} [mark]"));
        expect(await runWithEdit([read, ask, append])).toEqual(edited);
        expect(await runWithEdit([ask, read, append])).toEqual({ ...edited, persona: "edited [mark]" });
    });

    it("keeps the edit of a description a Lua script kept across its wait", async () => {
        const code = `
            wait = async(function(id)
                local desc = getDescription(id)
                alertInput(id, "wait"):await()
                setDescription(id, desc .. " [lua]")
            end)
        `;
        expect(await runWithEdit([{ type: "triggerlua", code }])).toEqual(edited);
        const reread = code.replace("desc .. ", "getDescription(id) .. ");
        expect(await runWithEdit([{ type: "triggerlua", code: reread }])).toEqual({ ...edited, desc: "edited [lua]" });
    });

    it("does not take a Lua setter's write for an edit when the same trigger writes the text again", async () => {
        const chaId = await seedCharacter({
            triggers: [
                trig("go", [
                    ef("v2SetCharacterDesc", v("first")),
                    ef("v2GetCharacterDesc", { outputVar: "desc" }),
                    { type: "triggerlua", code: `function go(id) setDescription(id, "from lua") end` },
                    ef("v2SetCharacterDesc", v("{{getvar::desc}} [mark]")),
                ]),
            ],
        });
        expect((await runManual(chaId, "go")).terminal?.type).toBe("done");
        expect((await readCharacter(chaId)).data.desc).toBe("first [mark]");
    });

    it.each(["the trigger that ran it", "another nested one"])(
        "does not take a nested trigger's write for an edit when %s then reads and sets the text",
        async (reader) => {
            const fields = ["CharacterDesc", "ReplaceGlobalNote", "PersonaDesc", "AuthorNote"];
            const nested = (target: string) => ef("v2RunTrigger", { target });
            const sets = (text: string) => fields.map((field) => ef(`v2Set${field}`, v(text)));
            const second = [...fields.map((field) => ef(`v2Get${field}`, { outputVar: field })), ...sets("second")];
            const chaId = await seedCharacter({
                triggers: [
                    trig("go", [nested("one"), ...(reader === "another nested one" ? [nested("two")] : second)]),
                    trig("one", sets("first")),
                    trig("two", second),
                ],
                bindPersona: true,
            });
            await editTexts(chaId, "before");
            expect((await runManual(chaId, "go", { bound: true })).terminal?.type).toBe("done");
            expect(await readTexts(chaId)).toEqual({
                desc: "second",
                replaceGlobalNote: "second",
                persona: "second",
                note: "second",
            });
        },
    );
});

describe("manual trigger command boundaries", () => {
    async function run(effects: unknown[], others: unknown[] = []): Promise<Chat> {
        const chaId = await seedCharacter({
            triggers: [trig("go", effects), ...others],
            chat: { scriptstate: { $x: "initial" }, note: "initial" },
        });
        const { terminal } = await runManual(chaId, "go");
        expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
        const chat = await readChat(chaId);
        expect(texts(chat)).toEqual(["char:greeting", "user:second"]);
        return chat.data;
    }

    it.each([false, true])(
        "shares ten nested levels with /trigger and continues the command pipeline (lowLevelAccess %s)",
        async (lowLevelAccess) => {
            const chaId = await seedCharacter({
                lowLevelAccess,
                triggers: [
                    ...Array.from({ length: 10 }, (_, i) => {
                        const target = `level${i + 1}`;
                        const call =
                            lowLevelAccess && i % 2 === 1
                                ? ef("v2RunTrigger", { target })
                                : ef("v2Command", v(`/trigger ${target}`));
                        return trig(`level${i}`, [call]);
                    }),
                    trig("level10", [
                        ef("v2RunTrigger", { target: "extra" }),
                        ef("v2Command", v("/trigger extra|/sendas finished")),
                    ]),
                    trig("extra", [say("char", "too deep")]),
                ],
            });
            const { terminal } = await runManual(chaId, "level0");
            expect(terminal?.type, JSON.stringify(terminal)).toBe("done");
            expect(texts(await readChat(chaId))).toEqual(["char:greeting", "user:second", "char:finished"]);
        },
    );

    it("keeps a slash command's variable value after an earlier trigger setter", async () => {
        const chat = await run([setVar("x", "=", "first"), ef("v2Command", v("/setvar key=x second"))]);
        expect(chat.scriptstate?.$x).toBe("second");
    });

    it("keeps a nested command's author note after an earlier outer setter", async () => {
        const chat = await run(
            [ef("v2SetAuthorNote", v("first")), ef("v2Command", v("/trigger inner"))],
            [trig("inner", [ef("v2SetAuthorNote", v("second"))])],
        );
        expect(chat.note).toBe("second");
    });

    it("applies the last setter to the variable value written by the command", async () => {
        const chat = await run([setVar("x", "=", "1"), ef("v2Command", v("/setvar key=x 2")), setVar("x", "+=", "1")]);
        expect(chat.scriptstate?.$x).toBe("3");
    });

    it("keeps a command's write when it runs inside a v2 nested trigger", async () => {
        const chat = await run(
            [setVar("x", "=", "first"), ef("v2RunTrigger", { target: "inner" })],
            [trig("inner", [ef("v2Command", v("/setvar key=x second"))])],
        );
        expect(chat.scriptstate?.$x).toBe("second");
    });
});
