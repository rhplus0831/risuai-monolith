// @vitest-environment node
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { serve } from "@hono/node-server";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { type ContextReport, historyDigest } from "../../../shared/contextReport.ts";
import { normalizeCharacter } from "../../../shared/characters.ts";
import type { botPreset, character, Chat } from "../../../shared/database.ts";
import type { LoreActive } from "../../../shared/lore/activation.ts";
import type { OpenAIChat } from "../../../shared/openai.ts";
import { resolveModelInfo } from "../../../shared/llm/models.ts";
import { LLMFormat } from "../../../shared/llm/types.ts";
import { templateFromTexts, type PromptItem } from "../../../shared/prompt.ts";
import { ChatTokenCounter } from "../../../shared/prompt/chatTokens.ts";
import { normalizePresetCollection } from "../data/normalize/presets.ts";
import { assemblePrompt, type AssemblyHost } from "../prompt/assemble.ts";
import * as hypaV3 from "../prompt/memory/hypav3.ts";
import {
    normalizePreset,
    PERSONA_ROOT_ALIASES,
    PRESET_DEFAULTS,
    PRESET_ROOT_ALIASES,
} from "../../../shared/presets.ts";
import { FORWARDED_MODEL_PRESET_KEYS, FORWARDED_PRESET_KEYS, SECTION_FIELDS } from "../../../shared/sections.ts";
import { allowListenerOrigin, createSigner, createTestServer, json } from "./testSupport.ts";
import { createNodeCbsEvaluator } from "./cbsHost.ts";
import {
    REPO_ROOT,
    readJson,
    type Fixture,
    scenario,
    type Entry,
    type Options,
    CHAT_CARD,
    LORE_BUDGET,
    contextAssembly,
    selectOnlyJob,
    countPromptTokens,
    fixed,
} from "./assembleHarness.ts";

// The prompt golden. The server `preview` job (`server/src/prompt/runner.ts` `runPromptJob`,
// `server/src/prompt/assemble.ts` `assemblePrompt`) on a real listening server with the default
// runner, seeded from the baseline scenario (`fixtures/baseline/scenario.json`, applied as the
// browser capture applied it: the base settings and the fixture's own onto the selected `Default`
// preset, the selected persona, and the settings sections), must produce the `formated` the browser
// path produced (`fixtures/baseline/prompts.json`, captured before any server code existed), the
// `lore` fixture taking the approved delta (`deltas/lore-regex-fix-prompts.json`). A difference
// here is a parity defect to attribute, never a fixture to recapture. The `presetChain` fixture
// checks the seeded pick in the assembled prompt and the `jinja` fixture checks the
// `previewPrompt` job's provider body against the captured one.
// This file also covers the final token recheck and the context report for lore and prompt trimming.

const SLOW = 60_000;

type Captured = Record<string, { formated: OpenAIChat[]; previewBody?: unknown }>;

const prompts = readJson("prompts.json") as Captured;
const loreDelta = readJson("deltas/lore-regex-fix-prompts.json") as {
    fixtures: { lore: { formated: OpenAIChat[] } };
};

/** The capture's `Math.random`: mulberry32, re-seeded before every capture unit. */
function mulberry32(seed: number) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

type Server = {
    rootDir: string;
    base: string;
    signer: Awaited<ReturnType<typeof createSigner>>;
    api(url: string, init?: RequestInit): Promise<{ status: number; body: any }>;
    single(kind: string): Promise<any>;
    reseed(): void;
    close(): Promise<void>;
};
let servers: Server[] = [];

/** A listening server with the default runner, its random re-seeded by `reseed()`. */
async function startServer(): Promise<Server> {
    const rootDir = mkdtempSync(path.join(os.tmpdir(), "risu-assemble-"));
    mkdirSync(path.join(rootDir, "dist"));
    writeFileSync(path.join(rootDir, "dist", "index.html"), "<!doctype html><html><head></head><body></body></html>");
    symlinkSync(path.join(REPO_ROOT, "public"), path.join(rootDir, "public"), "dir");
    // The tokenizer payloads (the fixtures' Llama and Llama 3 families).
    mkdirSync(path.join(rootDir, "server"));
    symlinkSync(path.join(REPO_ROOT, "server/assets"), path.join(rootDir, "server/assets"), "dir");
    cpSync(path.join(REPO_ROOT, "version.json"), path.join(rootDir, "version.json"));
    mkdirSync(path.join(rootDir, "save", "server"), { recursive: true });
    writeFileSync(path.join(rootDir, "save", "server", "password"), "pw");
    let random = mulberry32(scenario.environment.randomSeed);
    const server = createTestServer({ rootDir, generationRandom: () => random() });
    const node = serve({ fetch: server.app.fetch, port: 0, hostname: "127.0.0.1" }) as http.Server;
    await new Promise<void>((resolve) => node.once("listening", () => resolve()));
    allowListenerOrigin(node);
    server.context.attachWebSocket(node);
    const base = `http://127.0.0.1:${(node.address() as { port: number }).port}`;
    const signer = await createSigner();
    await fetch(`${base}/api/login`, json({ password: "pw", publicKey: signer.publicJwk }));
    const epoch = (
        (await (await fetch(`${base}/api/resources/ui`, { headers: { "risu-auth": await signer.jwt() } })).json()) as {
            epoch: string;
        }
    ).epoch;
    const api = async (url: string, init: RequestInit = {}) => {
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
    };
    const started: Server = {
        rootDir,
        base,
        signer,
        api,
        single: async (kind: string) => (await api(`/api/resources/${kind}/main`)).body,
        reseed() {
            random = mulberry32(scenario.environment.randomSeed);
        },
        async close() {
            await server.close();
            node.closeAllConnections();
            await new Promise((resolve) => node.close(resolve));
            rmSync(rootDir, { recursive: true, force: true });
        },
    };
    servers.push(started);
    return started;
}

/**
 * Seeds the scenario for one fixture the way the capture applied it: `baseSettings` then the
 * fixture's `settings`, each key to its home (a persona root alias onto the selected persona, a
 * forwarded prompt preset key onto the selected `Default` preset under its field name, a forwarded
 * model key onto the materialized model preset's main profile (`aiModel` as its `modelId`, the
 * profile options as they are; `subModel` the sub slot's model), else the section holding it);
 * the two extra presets through `normalizePreset`; every character with its chats.
 */
async function seed(s: Server, fixture: Fixture) {
    const settings = { ...scenario.baseSettings, ...fixture.settings };
    const presets = await s.single("presets");
    const modelPresets = await s.single("modelPresets");
    const modelProfiles = await s.single("modelProfiles");
    const defaultPreset: Record<string, unknown> = { ...presets.data[0], name: "Default" };
    const modelPreset: Record<string, unknown> = { ...modelPresets.data[0], name: "Default" };
    const mainProfile: Record<string, unknown> = { ...modelProfiles.data[0], name: "Default" };
    let subModel: string | undefined;
    const personas = structuredClone(scenario.personas) as Record<string, any>[];
    const selected = personas[(settings.selectedPersona as number | undefined) ?? 0];
    const sectionPatch: Record<string, Record<string, unknown>> = {};
    const forwarded = new Set<string>(FORWARDED_PRESET_KEYS as readonly string[]);
    const forwardedModel = new Set<string>(FORWARDED_MODEL_PRESET_KEYS as readonly string[]);
    const presetField = PRESET_ROOT_ALIASES as Record<string, string>;
    const personaField = PERSONA_ROOT_ALIASES as Record<string, string>;
    for (const [key, value] of Object.entries(settings)) {
        if (key === "selectedPersona") {
            continue;
        }
        if (Object.hasOwn(personaField, key)) {
            selected[personaField[key]] = value;
            continue;
        }
        if (forwarded.has(key)) {
            defaultPreset[presetField[key] ?? key] = structuredClone(value);
            continue;
        }
        if (forwardedModel.has(key)) {
            // The capture's settings hold no auxiliary slot choices; a model preset seed would need them.
            expect(key, `the model setting ${key} has a seed`).not.toBe("seperateModels");
            if (key === "aiModel") {
                mainProfile.modelId = value;
            } else if (key === "subModel") {
                subModel = value as string;
            } else if (key === "seperateModelsForAxModels") {
                modelPreset[key] = value;
            } else {
                mainProfile[key] = structuredClone(value);
            }
            continue;
        }
        const section = Object.entries(SECTION_FIELDS).find(([, fields]) =>
            (fields as readonly string[]).includes(key),
        )?.[0];
        // A setting with no home would be silently dropped from the seed: not a parity run.
        expect(section, `the setting ${key} has a home`).toBeDefined();
        (sectionPatch[section!] ??= {})[key] = structuredClone(value);
    }
    if (fixture.name === "presetChain") {
        // The capture's `presetChain` pick switched the whole preset: `Alpha`, a canonical preset,
        // brought the schema's default model with it. A pick now changes the prompt preset only (the
        // model fields live in model presets), so the model the capture assembled with is seeded as
        // the job's model preset's profile.
        mainProfile.modelId = PRESET_DEFAULTS.modelId;
        subModel = PRESET_DEFAULTS.modelId!;
    }
    // One profile when the main and sub models agree (every capture fixture), else a sub profile
    // with the same options, as the shared model preset fields applied to both.
    const profiles = [mainProfile];
    modelPreset.mainSlot = { profileId: mainProfile.id };
    modelPreset.subSlot = { profileId: mainProfile.id };
    if (subModel !== undefined && subModel !== mainProfile.modelId) {
        profiles.push({ ...mainProfile, id: "sub", name: "Sub", modelId: subModel });
        modelPreset.subSlot = { profileId: "sub" };
    }
    const ops: unknown[] = [
        {
            kind: "presets",
            id: "main",
            baseRevision: presets.revision,
            data: [
                defaultPreset,
                ...scenario.presets.map((preset) => normalizePreset(structuredClone(preset) as never)),
            ],
        },
        { kind: "modelProfiles", id: "main", baseRevision: modelProfiles.revision, data: profiles },
        { kind: "modelPresets", id: "main", baseRevision: modelPresets.revision, data: [modelPreset] },
        { kind: "personas", id: "main", baseRevision: (await s.single("personas")).revision, data: personas },
    ];
    for (const [section, patch] of Object.entries(sectionPatch)) {
        const current = await s.single(section);
        ops.push({ kind: section, id: "main", baseRevision: current.revision, data: { ...current.data, ...patch } });
    }
    const chats: unknown[] = [];
    for (const character of scenario.characters) {
        const { chats: charChats, chatPage: _chatPage, ...data } = structuredClone(character);
        ops.push({ kind: "characters", id: character.chaId, baseRevision: null, data });
        for (const chat of charChats ?? []) {
            chats.push({
                characterId: character.chaId,
                chatId: chat.id,
                baseRevision: null,
                // The capture had no chat binding: each chat is bound to the ids the preview job
                // sends, keeping a bound persona the fixture holds (else the selected one).
                ops: [
                    {
                        op: "create",
                        chat: {
                            ...chat,
                            modelPresetId: modelPreset.id,
                            promptPresetId: defaultPreset.id,
                            bindedPersona: chat.bindedPersona ?? selected.id,
                        },
                    },
                ],
            });
        }
    }
    const seeded = await s.api("/api/resources/batch", { method: "POST", body: JSON.stringify({ ops, chats }) });
    expect(seeded.status, JSON.stringify(seeded.body).slice(0, 500)).toBe(200);
    return {
        presets: (await s.single("presets")).data as { id: string; name: string }[],
        modelPresetId: modelPreset.id as string,
        selectedPersona: selected,
    };
}

/** Runs a preview job for the fixture and collects its events to the terminal. */
async function previewJob(s: Server, fixture: Fixture, kind: "preview" | "previewPrompt") {
    const { presets, modelPresetId, selectedPersona } = await seed(s, fixture);
    const read = await s.api("/api/resources/read", {
        method: "POST",
        body: JSON.stringify({ chats: [{ characterId: fixture.chaId, id: fixture.chatId }] }),
    });
    const chat = read.body.chats[0] as { revision: string; data: { bindedPersona?: string } };
    s.reseed();
    const created = await s.api("/api/generations", {
        method: "POST",
        body: JSON.stringify({
            kind,
            clientId: "tab",
            context: {
                characterId: fixture.chaId,
                chatId: fixture.chatId,
                presetId: presets[0].id,
                modelPresetId,
                personaId: chat.data.bindedPersona ?? selectedPersona.id,
                selectedPersonaId: selectedPersona.id,
                input: "",
                chatRevision: chat.revision,
                client: { viewport: scenario.environment.viewport, browserLanguage: scenario.environment.locale },
            },
        }),
    });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const url =
        `${s.base.replace("http", "ws")}/api/generations/${created.body.jobId}/ws` +
        `?risu-auth=${encodeURIComponent(await s.signer.jwt())}&clientId=tab&attach=1`;
    const ws = new WebSocket(url);
    const events: any[] = [];
    await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 45_000);
        ws.onmessage = (message) => {
            const event = JSON.parse(String(message.data));
            if (event.type === "ping") {
                return;
            }
            events.push(event);
            if (event.type === "done" || event.type === "error") {
                clearTimeout(timer);
                resolve();
            }
        };
    });
    ws.close();
    return { events, terminal: events.at(-1) };
}

beforeAll(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(async () => {
    await Promise.all(servers.map((server) => server.close()));
    servers = [];
    vi.restoreAllMocks();
});

describe("the prompt golden (the browser capture)", () => {
    const fixtureOf = (name: string) => scenario.prompts.find((fixture) => fixture.name === name)!;
    const expectedOf = (name: string) => (name === "lore" ? loreDelta.fixtures.lore.formated : prompts[name].formated);

    for (const name of ["plain", "jinja", "lore"]) {
        it(
            `assembles the ${name} fixture's prompt as the browser did`,
            async () => {
                const s = await startServer();
                const { terminal } = await previewJob(s, fixtureOf(name), "preview");
                expect(terminal.type, JSON.stringify(terminal)).toBe("done");
                expect(terminal.result.messages).toEqual(expectedOf(name));
                expect(terminal.stopped).toBeUndefined();
            },
            SLOW,
        );
    }

    it(
        "assembles the seeded presetChain prompt without sending a separate preset event",
        async () => {
            const s = await startServer();
            const { events, terminal } = await previewJob(s, fixtureOf("presetChain"), "preview");
            expect(terminal.type, JSON.stringify(terminal)).toBe("done");
            expect(terminal.result.messages).toEqual(expectedOf("presetChain"));
            expect(events.map((event) => event.type)).not.toContain("preset");
        },
        SLOW,
    );

    it(
        "renders the jinja fixture's previewPrompt body (the Ooba request) as the browser did",
        async () => {
            const s = await startServer();
            const { terminal } = await previewJob(s, fixtureOf("jinja"), "previewPrompt");
            expect(terminal.type, JSON.stringify(terminal)).toBe("done");
            expect(typeof terminal.result).toBe("string");
            expect(JSON.parse(terminal.result)).toEqual(prompts.jinja.previewBody);
        },
        SLOW,
    );
});

it.each([
    ["ollama-cloud", "Nimbus", "Ollama Cloud Nimbus"],
    ["ollama-cloud", "", "Ollama Cloud cloud-id"],
    ["ollama-hosted", "Nimbus", "Ollama Local Desktop"],
])(
    "labels the assembled reply for %s before the provider responds (%#)",
    async (aiModel, ollamaCloudModelName, expected) => {
        const { run } = contextAssembly({
            messages: [{ chatId: "u", data: "Question" }],
            db: {
                aiModel,
                ollamaRequestFormat: LLMFormat.OpenAICompatible,
                ollamaCloudModelName,
                ollamaCloudModel: "cloud-id",
                ollamaModelName: "Desktop",
            },
        });
        expect((await run()).generationInfo.model).toBe(expected);
    },
);

it("assembles the valid Bias pairs from a preset saved with malformed rows", async () => {
    const [preset] = normalizePresetCollection([
        { bias: [["hello", 5], [1234, -100], null, ["missing"], ["string", "1"], ["extra", 1, 2], ["ban", -101]] },
    ]);
    const { host } = contextAssembly({
        messages: [{ chatId: "u", data: "Question" }],
        db: { bias: preset.bias },
    });
    const result = await assemblePrompt(host, {
        chatAdditonalTokens: 3,
        continue: false,
        generationId: "bias",
        stageTimings: { stage1Duration: 0, stage2Duration: 0 },
    });
    expect(result).toMatchObject({
        type: "prompt",
        biases: [
            ["hello", 5],
            ["ban", -101],
        ],
    });
});

it.each([
    [
        "the text between two reasoning blocks",
        "<Thoughts>a</Thoughts>one<Thoughts>b</Thoughts>two",
        "onetwo",
        ["a", "b"],
    ],
    [
        "text that names a closing tag",
        "<Thoughts>a</Thoughts>End it with </Thoughts> now.",
        "End it with </Thoughts> now.",
        ["a"],
    ],
    [
        "text that names an opening tag",
        "Open <Thoughts> first.<Thoughts>b</Thoughts>two",
        "Open <Thoughts> first.two",
        ["b"],
    ],
    [
        "only the text after reasoning that names a tag",
        "<Thoughts>\nThe preset wants <Thoughts> first.\n</Thoughts>\none<Thoughts>\nI end with </Thoughts> here.</Thoughts>\n\ntwo",
        "one\n\ntwo",
        ["\nThe preset wants <Thoughts> first.\n", "\nI end with </Thoughts> here."],
    ],
])("keeps %s of a stored reply in the history", async (_name, data, content, thoughts) => {
    const { run } = contextAssembly({
        messages: [
            { chatId: "u1", data: "Question" },
            { chatId: "r1", role: "char", data },
            { chatId: "u2", data: "Next" },
        ],
    });
    expect((await run()).formated.find((entry) => entry.memo === "r1")).toMatchObject({ content, thoughts });
});

describe("assemblePrompt final token recheck", () => {
    it("allows a memory step to retry a rejected token count within the same assembly", async () => {
        const { run, counts } = contextAssembly({
            messages: [{ chatId: "latest", data: "Keep this question" }],
            character: { supaMemory: true },
            hypaV3: true,
        });
        const failure = new Error("temporary tokenizer failure");
        let failed = false;
        counts.mockImplementation(async (entry) => {
            if (entry.content === "Memory candidate" && !failed) {
                failed = true;
                throw failure;
            }
            return entry.content.length + 3;
        });
        // The memory boundary retries its candidate after a transient tokenizer failure.
        const originalPrepare = hypaV3.prepareHypaV3;
        const memory = vi
            .spyOn(hypaV3, "prepareHypaV3")
            .mockImplementation(async (host, chats, currentTokens, max, room, tokenizer, options) => {
                const candidate: OpenAIChat = { role: "system", content: "Memory candidate" };
                await expect(tokenizer.tokenizeChat(candidate)).rejects.toBe(failure);
                expect(await tokenizer.tokenizeChat({ ...candidate })).toBe(19);
                expect(await tokenizer.tokenizeChat({ ...candidate })).toBe(19);
                return originalPrepare(host, chats, currentTokens, max, room, tokenizer, options);
            });
        try {
            expect((await run()).texts).toContain("Keep this question");
            expect(memory).toHaveBeenCalledTimes(1);
            expect(counts.mock.calls.filter(([entry]) => entry.content === "Memory candidate")).toHaveLength(2);
        } finally {
            memory.mockRestore();
        }
    });
    // Keep the public assembler real; only its I/O services and text encoder are deterministic.
    // One character is one text token, three tokens of overhead per message, and real image rules.
    function assembly(messages: { chatId: string; data: string }[], depthText: string) {
        const character = {
            ...scenario.characters[0],
            type: "character",
            chaId: "counter",
            name: "Counter",
            firstMessage: "",
            alternateGreetings: [],
            exampleMessage: "",
            desc: "",
            personality: "",
            scenario: "",
            additionalText: "",
            bias: [],
            depth_prompt: { depth: 0, prompt: depthText },
        } as unknown as AssemblyHost["speaker"];
        const chat: ReturnType<AssemblyHost["chat"]> = {
            id: "k",
            fmIndex: -1,
            name: "Counter",
            note: "",
            localLore: [],
            message: messages.map((message) => ({ ...message, role: "user" })),
        };
        const tokenizer = new ChatTokenCounter(3, "noName", {
            count: async (text) => text.length,
            supportsInlayImage: () => true,
            mainModel: () => resolveModelInfo("gpt4o"),
            gptVisionQuality: () => "high",
        });
        const host: AssemblyHost = {
            db: {
                ...scenario.baseSettings,
                ...normalizePreset({}),
                aiModel: "gpt4o",
                maxContext: 700,
                maxResponse: 10,
                bias: [],
                personaPrompt: "",
                promptInfoInsideChat: false,
                promptTemplate: [{ type: "chat", rangeStart: 0, rangeEnd: "end" }],
                promptSettings: { trimStartNewChat: true, sendName: false },
            } as unknown as AssemblyHost["db"],
            owner: character,
            speaker: character,
            chatRef: { chaId: "counter", chatId: "k" },
            parse: (text) => text,
            chat: () => chat,
            findCharacter: () => character,
            userName: () => "User",
            personaPrompt: () => "",
            activateLore: async () => ({
                actives: [],
                matchLog: [],
                budget: { used: 0, limit: 0, rejectedCount: 0, rejectedTokens: 0, rejected: [] },
                scanned: [],
            }),
            scripts: {
                process: async (_char, data) => ({ data, emoChanged: false }),
                editRequest: async (_char, messages) => messages,
            },
            runStartTrigger: async () => null,
            runEditRequest: async (messages) => messages,
            readInlay: async (id, caption) => {
                const data = `data:image/png;base64,${id}`;
                return caption
                    ? { type: "caption", data: await caption(data) }
                    : { type: "image", data, width: 512, height: 512 };
            },
            readAsset: async () => null,
            moduleAssets: () => [],
            moduleToggles: () => "",
            runCurrentChatFunction() {},
            setLastMemory() {},
            memoryTrim: { enabled: () => false, confirm: async () => "trim" },
            memory: { embeddings: { db: {} } } as AssemblyHost["memory"],
            memoryJob: selectOnlyJob,
            writeMemory() {},
            endMemoryProgress() {},
            stage() {},
            captionImage: async () => {
                throw new Error("Images must remain multimodal");
            },
            tokenizer,
            tokenScope: "counting",
            getModelInfo: (id) => resolveModelInfo(id),
            fence() {},
        };
        return {
            tokenizer,
            host,
            chat,
            run: () =>
                assemblePrompt(host, {
                    chatAdditonalTokens: 3,
                    continue: false,
                    generationId: "counting",
                    stageTimings: { stage1Duration: 0, stage2Duration: 0 },
                }),
        };
    }

    it.each([
        { role: "user", template: "[{{char}}] {{slot}}", content: "[Counter] History text" },
        { role: "assistant", template: "[{{char}}] {{slot}}", content: "[Counter] History text" },
        { role: "system", template: "", content: "<Counter's Message>\nHistory text\n</Counter's Message>" },
    ] as const)(
        "uses the legacy sendName template and $role role in solo chat history",
        async ({ role, template, content }) => {
            const { chat, host, run } = assembly([{ chatId: "m", data: "History text" }], "");
            Object.assign(chat.message[0], { role: role === "user" ? "char" : "user", saying: host.speaker.chaId });
            host.db.promptSettings.sendName = true;
            host.db.groupTemplate = template;
            host.db.groupOtherBotRole = role;
            host.parse = (text, arg) =>
                typeof arg?.chara === "string" ? text.replaceAll("{{char}}", arg.chara) : text;

            const result = await run();
            if (result.type !== "prompt") throw new Error(JSON.stringify(result));
            expect(result.formated.find((message) => message.memo === "m")).toMatchObject({ role, content, attr: [] });
        },
    );

    it("keeps private memo text out of the assembled prompt", async () => {
        const { chat, host, run } = assembly([{ chatId: "m", data: "Visible conversation" }], "");
        const marker = "PRIVATE-MEMO-MARKER-8391";
        chat.memos = { note: { text: marker, messageIds: ["m"], createdAt: 0, updatedAt: 1, pinned: true } };
        chat.note = "Visible author note";
        host.db.promptTemplate = [{ type: "authornote" }, { type: "chat", rangeStart: 0, rangeEnd: "end" }];
        const result = await run();
        expect(result.type).toBe("prompt");
        if (result.type !== "prompt") throw new Error(JSON.stringify(result));
        expect(JSON.stringify(result.formated)).toContain("Visible conversation");
        expect(JSON.stringify(result.formated)).toContain("Visible author note");
        expect(JSON.stringify(result)).not.toContain(marker);
    });

    it("snapshots toggle labels and raw text using chat, legacy, and kind defaults including the owner", async () => {
        const { host, chat, run } = assembly([{ chatId: "m", data: "hello" }], "");
        Object.assign(host.db, {
            promptInfoInsideChat: true,
            botPresets: [{ name: "Snapshot preset" }],
            botPresetsId: 0,
            customPromptTemplateToggle: [
                "mode=Default mode=select=First,Second",
                "pick=Picked mode=select=First,Second",
                "text=Cleared text=text",
                "area=Raw area=textarea",
                "empty_text=Unset text=text",
                "empty_area=Unset area=textarea",
                "on=Enabled checkbox",
                "off=Disabled checkbox",
                "odd=Non-one checkbox",
                "unset=Unset checkbox",
                "first=Preset first=text",
                "section=Section=group",
                "end=End=groupEnd",
                "rule=Rule=divider",
                "help=Help=caption",
            ].join("\n"),
            globalChatVariables: {
                toggle_pick: "0",
                toggle_text: "legacy text",
                toggle_area: "legacy\narea",
                toggle_on: "1",
                toggle_off: "1",
            },
        });
        chat.GLGlobalVariables = {
            toggle_pick: "1",
            toggle_text: "",
            toggle_off: "0",
            toggle_odd: "true",
            toggle_owner: "owner raw",
        };
        host.moduleToggles = () =>
            "module=Module mode=select=Module first,Module second\nfirst=Module duplicate\nmodule_first=Module first=text";
        host.owner = {
            ...host.owner,
            customModuleToggle:
                "owner=Owner text=textarea\nowner_mode=Owner mode=select=Owner first,Owner second\nmodule_first=Owner duplicate",
        } as AssemblyHost["owner"];
        // Prompt info reads toggles from the chat owner.
        host.speaker = { ...host.speaker, customModuleToggle: "speaker=Speaker-only text=text" };
        const result = await run();
        expect(result.type).toBe("prompt");
        if (result.type !== "prompt") throw new Error(JSON.stringify(result));
        expect(result.promptInfo).toMatchObject({
            promptName: "Snapshot preset",
            promptToggles: [
                { key: "Default mode", value: "First" },
                { key: "Picked mode", value: "Second" },
                { key: "Cleared text", value: "" },
                { key: "Raw area", value: "legacy\narea" },
                { key: "Unset text", value: "" },
                { key: "Unset area", value: "" },
                { key: "Enabled checkbox", value: "ON" },
                { key: "Preset first", value: "" },
                { key: "Module mode", value: "Module first" },
                { key: "Module first", value: "" },
                { key: "Owner text", value: "owner raw" },
                { key: "Owner mode", value: "Owner first" },
            ],
        });
    });

    const cardBody = "Prompt card before editRequest";
    it.each([
        { info: false, text: true, stored: undefined },
        { info: true, text: false, stored: undefined },
        { info: true, text: true, stored: [{ role: "system", content: cardBody }] },
    ])(
        "runs editRequest once and saves pre-hook card text only with both options enabled (info=$info, text=$text)",
        async ({ info, text, stored }) => {
            const { host, run } = assembly([{ chatId: "m", data: "hello" }], "");
            Object.assign(host.db, {
                botPresets: [{ name: "Test preset" }],
                botPresetsId: 0,
                promptInfoInsideChat: info,
                promptTextInfoInsideChat: text,
                promptTemplate: [
                    { type: "plain", type2: "normal", role: "system", text: cardBody },
                    { type: "chat", rangeStart: 0, rangeEnd: "end" },
                ],
            });
            host.runEditRequest = vi.fn(async (messages: OpenAIChat[]) => {
                for (const message of messages) {
                    message.content += " [edited]";
                }
                return messages;
            });

            const result = await run();
            expect(result.type).toBe("prompt");
            if (result.type !== "prompt") throw new Error(JSON.stringify(result));
            expect(host.runEditRequest).toHaveBeenCalledTimes(1);
            expect(result.promptInfo.promptName).toBe(info ? "Test preset" : undefined);
            expect(result.formated).toContainEqual(
                expect.objectContaining({ role: "system", content: `${cardBody} [edited]` }),
            );
            expect(result.promptInfo.promptText).toEqual(stored);
        },
    );

    it("removes the whole trimmed message including its images and reports the returned prompt's token count", async () => {
        for (const suffix of [" {{inlay::first}} {{inlay::second}}", ""]) {
            const depth = "d".repeat(650);
            const { run, tokenizer } = assembly(
                [
                    { chatId: "old", data: "x".repeat(50) + suffix },
                    { chatId: "kept", data: "keep" },
                ],
                depth,
            );
            // Both histories fit before the late depth prompt; only the final recheck trims.
            const result = await run();
            expect(result.type).toBe("prompt");
            if (result.type !== "prompt") throw new Error(JSON.stringify(result));
            expect(result.formated.map(({ role, content, multimodals }) => ({ role, content, multimodals }))).toEqual([
                { role: "user", content: "keep", multimodals: undefined },
                { role: "system", content: depth, multimodals: undefined },
            ]);
            expect(result.generationInfo.inputTokens).toBe(660); // (4 + 3) + (650 + 3).
            expect(result.generationInfo.inputTokens).toBe(await countPromptTokens(tokenizer, result.formated));
        }
    });

    it("includes an image inlay's caption in the prompt for a model without image input", async () => {
        const { host, run } = assembly([{ chatId: "m", data: "Describe {{inlay::photo}}" }], "");
        host.db.aiModel = "gpt35";
        host.captionImage = vi.fn(async () => "A red kite above a field");

        const result = await run();

        expect(result.type).toBe("prompt");
        if (result.type !== "prompt") throw new Error(JSON.stringify(result));
        expect(result.formated).toMatchObject([
            { role: "user", content: "Describe [A red kite above a field]", memo: "m" },
        ]);
        expect(result.formated[0].multimodals).toBeUndefined();
        expect(host.captionImage).toHaveBeenCalledExactlyOnceWith("data:image/png;base64,photo");
    });

    it("keeps an untrimmed image-only message even when a preceding text message is trimmed", async () => {
        const { run, tokenizer } = assembly(
            [
                { chatId: "old", data: "x".repeat(100) },
                { chatId: "image-only", data: "{{inlay::kept}}" },
            ],
            "d".repeat(400),
        );
        const result = await run();
        expect(result.type).toBe("prompt");
        if (result.type !== "prompt") throw new Error(JSON.stringify(result));
        expect(result.formated).toHaveLength(2);
        expect(result.formated[0]).toMatchObject({
            role: "user",
            content: "",
            memo: "image-only",
            multimodals: [{ type: "image", base64: "data:image/png;base64,kept", width: 512, height: 512 }],
        });
        expect(result.formated[1]).toEqual({ role: "system", content: "d".repeat(400) });
        expect(result.generationInfo.inputTokens).toBe(661); // 255 + 3 for the image message; 400 + 3 for depth.
        expect(result.generationInfo.inputTokens).toBe(await countPromptTokens(tokenizer, result.formated));
    });
});

describe("the context report", () => {
    const plain = (type2: "main" | "globalNote" | "normal", text: string): PromptItem => ({
        type: "plain",
        type2,
        text,
        role: "system",
    });

    const NEW_CHAT_TOKENS = "[Start a new chat]".length + 3; // 21

    it("@@inject_replace inserts and counts literal dollar sequences in a template card", async () => {
        const prompt = "$$ $& $` $'";
        const { run } = contextAssembly({
            messages: [],
            template: [plain("main", "before slot after slot")],
            lore: [
                {
                    entry: 0,
                    constant: false,
                    cacheable: true,
                    depth: 0,
                    pos: "",
                    prompt,
                    role: "system",
                    order: 0,
                    tokens: prompt.length,
                    priority: 0,
                    source: "replace",
                    inject: { operation: "replace", location: "main", param: "slot", lore: false },
                },
            ],
        });
        const { texts, report } = await run();
        const expected = `before ${prompt} after slot`;
        expect(texts).toEqual([expected]);
        expect(report.input).toBe(expected.length + 3);
    });

    it("returns the lore budget alert before memory, tool listing and recount, while ordinary assembly reports rejections", async () => {
        const { host, counts, run } = contextAssembly({ messages: [{ chatId: "u", data: "Question" }], hypaV3: true });
        host.activateLore = async (options) => ({
            actives: [],
            matchLog: [],
            budget: structuredClone(LORE_BUDGET),
            scanned: [],
            ...(options?.stopOverBudget ? { stopped: true as const } : {}),
        });
        const memoryRequest = vi.spyOn(host.memory, "request");
        const memoryWrite = vi.spyOn(host, "writeMemory");
        const stages = vi.spyOn(host, "stage");
        const tools = vi.fn(async () => 0);
        host.toolSchemaTokens = tools;
        const result = await assemblePrompt(host, {
            chatAdditonalTokens: 3,
            continue: false,
            generationId: "lore-budget",
            stageTimings: { stage1Duration: 0, stage2Duration: 0 },
            stopOverLoreBudget: true,
        });
        const lore = {
            budgetUsed: 12,
            budget: 100,
            rejectedCount: 9,
            rejectedTokens: 40,
            rejected: [
                { name: "n".repeat(79) + "…", tokens: 32 },
                ...Array.from({ length: 7 }, (_, i) => ({ name: `entry ${i + 1}`, tokens: 1 })),
            ],
        };
        expect(result).toMatchObject({ type: "alert", code: "loreOverBudget", lore });
        expect(memoryRequest).not.toHaveBeenCalled();
        expect(memoryWrite).not.toHaveBeenCalled();
        expect(stages).not.toHaveBeenCalledWith("memory");
        expect(tools).not.toHaveBeenCalled();
        expect(counts).not.toHaveBeenCalled();
        expect((await run()).report.lore).toEqual({ ...lore, active: 0 });
    });

    describe("the no-memory trim question", () => {
        it("asks nothing when the dropped history prefix is entirely blank after editprocess", async () => {
            const { run, host } = contextAssembly({
                greeting: "ERASE",
                messages: [
                    { chatId: "blank", data: "ERASE" },
                    { chatId: "kept", data: "keep" },
                ],
                maxContext: 67,
                memoryMode: "hypaV3",
            });
            host.scripts.process = async (_char, data, mode) => ({
                data: mode === "editprocess" && data === "ERASE" ? "" : data,
                emoChanged: false,
            });
            const confirm = vi.spyOn(host.memoryTrim, "confirm");

            // 10 response + 50 allowance + two blank entries (3 each) + "keep" (7) = 73.
            // The 67-token context drops both blanks and keeps the non-blank tail.
            const { formated } = await run();

            expect(confirm).not.toHaveBeenCalled();
            expect(formated.map(({ memo, content }) => ({ memo, content }))).toEqual([
                { memo: "kept", content: "keep" },
            ]);
        });

        it("asks when a dropped history entry contains whitespace after a blank greeting", async () => {
            const { run, host } = contextAssembly({
                greeting: "ERASE",
                messages: [
                    { chatId: "space", data: " " },
                    { chatId: "kept", data: "keep" },
                ],
                maxContext: 67,
                memoryMode: "hypaV3",
            });
            host.scripts.process = async (_char, data, mode) => ({
                data: mode === "editprocess" && data === "ERASE" ? "" : data,
                emoChanged: false,
            });
            const confirm = vi.spyOn(host.memoryTrim, "confirm");

            // 60 reserved + 3 blank greeting + 4 whitespace entry + 7 tail = 74.
            // Reaching 67 drops the greeting and the space, which is not exactly "".
            const { formated } = await run();

            expect(confirm).toHaveBeenCalledTimes(1);
            expect(formated.map(({ memo, content }) => ({ memo, content }))).toEqual([
                { memo: "kept", content: "keep" },
            ]);
        });
    });

    it.each(["toolSchemas", "interceptions"] as const)(
        "reserves %s beside messages and the response, reducing or omitting trim headroom",
        async (kind) => {
            const old = "o".repeat(100);
            const recent = "r".repeat(20);
            // Text length plus three per message: greeting 6, old 103, recent 23.
            // The earlier trim ledger also reserves 50 tokens of assembly overhead.
            for (const charge of [undefined, 0, 20, 120, 165]) {
                const { host, run } = contextAssembly({
                    maxContext: 300,
                    messages: [
                        { chatId: "old", data: old },
                        { chatId: "recent", data: recent },
                    ],
                });
                if (charge !== undefined) {
                    if (kind === "toolSchemas") host.toolSchemaTokens = async () => charge;
                    else
                        host.insertedMessages =
                            charge === 0
                                ? []
                                : [
                                      { role: "system", content: "start" }, // 8 tokens, including message overhead.
                                      { role: "user", content: "e".repeat(charge - 8 - 3) },
                                  ];
                }
                const { texts, report, generationInfo } = await run();
                const trimmed = charge === 165;
                expect(texts, `charge ${charge}`).toEqual(trimmed ? [recent] : ["Hi!", old, recent]);
                expect(report.input).toBe(trimmed ? 23 : 132);
                expect(generationInfo.outputTokens).toBe(10);
                expect(report.input + (charge ?? 0) + generationInfo.outputTokens!).toBeLessThanOrEqual(300);
                if (charge) expect(report[kind]).toBe(charge);
                else expect(report).not.toHaveProperty(kind);
                if ((charge ?? 0) > 108) expect(report).not.toHaveProperty("trim");
                else expect(report.trim?.headroom).toBe(300 - 10 - 50 - 132 - (charge ?? 0));
            }
        },
    );

    it("subtracts interception tokens when clamping a fractional output estimate", async () => {
        const { host, run } = contextAssembly({
            greeting: "",
            messages: [{ chatId: "u", data: "x" }],
            // The prompt recheck fits exactly, but adding the reservations rounds the total up.
            maxContext: 63.199999999999996,
            db: { maxResponse: 8.2 },
        });
        host.insertedMessages = [{ role: "system", content: "s".repeat(48) }];

        const { report, generationInfo } = await run();
        expect(report.input).toBe(4);
        expect(report.interceptions).toBe(51);
        expect(generationInfo.outputTokens).toBe(8.199999999999996);
    });

    it("refuses when protected content, tool schemas, interceptions and the response exceed context", async () => {
        const { host } = contextAssembly({
            maxContext: 300,
            template: [plain("main", "p".repeat(50)), CHAT_CARD],
            messages: [
                { chatId: "old", data: "o".repeat(100) },
                { chatId: "recent", data: "r".repeat(20) },
            ],
        });
        host.toolSchemaTokens = async () => 7;
        host.insertedMessages = [{ role: "system", content: "i".repeat(247) }];
        // Before insertion, all history fits: 53 fixed + 132 history + 10 response + 50 overhead.
        // The latest user turn stays: 53 fixed + 23 user + 7 schemas + 250 inserted + 10 response = 343.
        const result = await assemblePrompt(host, {
            chatAdditonalTokens: 3,
            continue: false,
            generationId: "counting",
            stageTimings: { stage1Duration: 0, stage2Duration: 0 },
        });
        expect(result).toEqual({
            type: "error",
            error: "Error: The minimum required token is greater than the max context size.\n\nAt token rechecking. Required Tokens: 343",
        });
    });

    it("attributes a template prompt with full history by section and records the trim ledger", async () => {
        const { run, chat, counts } = contextAssembly({
            template: [plain("main", "MAIN"), plain("globalNote", "NOTE!"), plain("normal", "P"), CHAT_CARD],
            promptSettings: { trimStartNewChat: false },
            messages: [
                { chatId: "u1", data: "hello" },
                { chatId: "c1", data: "hey there", role: "char" },
                { chatId: "u2", data: "ok" },
            ],
        });
        const { report, texts } = await run();
        // The three system cards merge into one entry (two "\n\n" joins: 19 counted, 17 sent); the
        // new-chat marker is uncounted when pushed and 21 in the recheck.
        expect(texts).toEqual(["MAIN\n\nNOTE!\n\nP", "[Start a new chat]", "Hi!", "hello", "hey there", "ok"]);
        const expected: ContextReport = {
            ...fixed(chat),
            input: 17 + 21 + 6 + 8 + 12 + 5,
            sections: [
                { kind: "main", tokens: 7 },
                { kind: "globalNote", tokens: 8 },
                { kind: "plain", tokens: 4 },
                { kind: "history", tokens: 6 + 8 + 12 + 5 },
            ],
            adjustment: 21 - 2,
            attributionExact: true,
            history: { total: 4, kept: 4, totalUser: 2, keptUser: 2, droppedTokens: 0 },
            trim: {
                // 400 − (10 + 50 + 19 cards + 31 history)
                headroom: 290,
                queue: [
                    { tokens: NEW_CHAT_TOKENS, kind: "marker", user: false },
                    { tokens: 6, kind: "message", user: false },
                    { tokens: 8, kind: "message", user: true },
                    { tokens: 12, kind: "message", user: false },
                    { tokens: 5, kind: "message", user: true },
                ],
                perMessage: 3,
            },
        };
        expect(report).toEqual(expected);
        // Rechecks reuse history counts; only the merged system entry and marker are new.
        expect(counts).toHaveBeenCalledTimes(3 + 1 + 3 + 2);
    });

    it("keeps the trim loop's order in the queue (examples, the marker, then messages) and counts what it dropped", async () => {
        const examples = "<START>\n{{user}}: ex u\n{{char}}: ex c";
        const messages: Entry[] = [
            { chatId: "m1", data: "a".repeat(20) },
            { chatId: "m2", data: "b".repeat(20), role: "char" },
            { chatId: "m3", data: "c" },
        ];
        // The ledger: 60 + 21 (example marker) + 7 + 7 + 0 (marker) + 6 + 23 + 23 + 4 = 151.
        const partial = contextAssembly({
            examples,
            messages,
            maxContext: 140,
            promptSettings: { trimStartNewChat: false },
        });
        const a = await partial.run();
        expect(a.texts).toEqual(["ex u", "ex c", "[Start a new chat]", "Hi!", "a".repeat(20), "b".repeat(20), "c"]);
        expect(a.report).toEqual({
            ...fixed(partial.chat, 140),
            input: 7 + 7 + 21 + 6 + 23 + 23 + 4,
            sections: [
                { kind: "examples", tokens: 14 },
                { kind: "history", tokens: 56 },
            ],
            adjustment: 21,
            attributionExact: true,
            history: { total: 4, kept: 4, totalUser: 2, keptUser: 2, droppedTokens: 0 },
            trim: {
                headroom: 140 - (151 - 21),
                queue: [
                    { tokens: 7, kind: "example", user: false },
                    { tokens: 7, kind: "example", user: false },
                    { tokens: NEW_CHAT_TOKENS, kind: "marker", user: false },
                    { tokens: 6, kind: "message", user: false },
                    { tokens: 23, kind: "message", user: true },
                    { tokens: 23, kind: "message", user: false },
                    { tokens: 4, kind: "message", user: true },
                ],
                perMessage: 3,
            },
        });
        // Trimming and rechecking reuse the three example, greeting and three history counts.
        expect(partial.counts).toHaveBeenCalledTimes(3 + 1 + 3);

        // 151 → drop the example marker, both examples, the marker (21), and the greeting: 89 ≤ 92.
        const deep = contextAssembly({
            examples,
            messages,
            maxContext: 92,
            promptSettings: { trimStartNewChat: false },
        });
        const b = await deep.run();
        expect(b.texts).toEqual(["a".repeat(20), "b".repeat(20), "c"]);
        expect(b.report).toEqual({
            ...fixed(deep.chat, 92),
            input: 50,
            sections: [{ kind: "history", tokens: 50 }],
            adjustment: 0,
            attributionExact: true,
            history: { total: 4, kept: 3, totalUser: 2, keptUser: 2, droppedTokens: 6 },
            trim: {
                headroom: 3,
                queue: [
                    { tokens: 23, kind: "message", user: true },
                    { tokens: 23, kind: "message", user: false },
                    { tokens: 4, kind: "message", user: true },
                ],
                perMessage: 3,
            },
        });
        expect(deep.counts).toHaveBeenCalledTimes(3 + 1 + 3);
        const counted = deep.counts.mock.calls.map(([entry]) => `${entry.role}:${entry.content}`);
        expect(new Set(counted).size).toBe(counted.length);

        // The queue holds at most eight entries, the greeting first.
        const long = contextAssembly({
            messages: Array.from({ length: 12 }, (_, i) => ({
                chatId: `m${i}`,
                data: "x",
                role: i % 2 ? "char" : "user",
            })),
        });
        const c = await long.run();
        expect(c.report.trim?.queue).toEqual([
            { tokens: 6, kind: "message", user: false },
            ...Array.from({ length: 7 }, (_, i) => ({ tokens: 4, kind: "message", user: i % 2 === 0 })),
        ]);
        expect(c.report.history).toEqual({ total: 13, kept: 13, totalUser: 6, keptUser: 6, droppedTokens: 0 });
    });

    it("marks retained history after the token recheck in template and legacy layouts", async () => {
        for (const legacy of [false, true]) {
            const depth = "d".repeat(150);
            const { texts, formated, report } = await contextAssembly({
                greeting: "",
                messages: ["one", "two", "three", "four", "five"].map((data) => ({ chatId: data, data })),
                maxContext: 200,
                db: { mainPrompt: "Rules", automaticCachePoint: true },
                template: legacy ? null : [{ type: "plain", type2: "main", role: "system", text: "Rules" }, CHAT_CARD],
                character: { depth_prompt: { depth: 0, prompt: depth } },
            }).run();
            // Rules (8), history (34), and late depth (153) need 195 tokens; the budget is 190.
            expect(texts).toEqual(["Rules", "two", "three", "four", "five", depth]);
            expect(formated.filter((entry) => entry.cachePoint).map((entry) => entry.content)).toEqual([
                "Rules",
                "three",
                "four",
                "five",
            ]);
            expect(report.history).toMatchObject({ total: 5, kept: 4 });
        }
    });

    it("preserves manual cache boundaries and never marks a shared overlapping history entry", async () => {
        const messages = ["one", "two", "three", "four", "five"].map((data) => ({ chatId: data, data }));
        const manual = await contextAssembly({
            greeting: "",
            messages,
            db: { automaticCachePoint: true },
            template: [
                { type: "plain", type2: "main", role: "system", text: "Before cache" },
                { type: "cache", name: "Cache", role: "all", depth: 1 },
                { type: "plain", type2: "normal", role: "system", text: "After cache" },
                CHAT_CARD,
            ],
        }).run();
        expect(manual.texts).toEqual(["Before cache", "After cache", ...messages.map(({ data }) => data)]);
        expect(manual.formated.filter((entry) => entry.cachePoint).map((entry) => entry.content)).toEqual([
            "Before cache",
        ]);
        const overlap = await contextAssembly({
            greeting: "",
            messages,
            db: { automaticCachePoint: true },
            template: [CHAT_CARD, { type: "chat", rangeStart: -1, rangeEnd: "end" }],
        }).run();
        expect(overlap.texts).toEqual(["one", "two", "three", "four", "five", "five"]);
        expect(overlap.formated[4]).toBe(overlap.formated[5]);
        expect(overlap.formated.filter((entry) => entry.cachePoint).map((entry) => entry.content)).toEqual([
            "two",
            "three",
            "four",
        ]);
    });

    it("counts a message emitted by overlapping chat ranges once; the duplicate goes to the adjustment", async () => {
        const { run, chat } = contextAssembly({
            template: [CHAT_CARD, { type: "chat", rangeStart: -1, rangeEnd: "end" }],
            messages: [
                { chatId: "u1", data: "hello" },
                { chatId: "c1", data: "yo", role: "char" },
            ],
        });
        const { report, formated, texts } = await run();
        expect(texts).toEqual(["Hi!", "hello", "yo", "yo"]);
        expect(formated[2]).toBe(formated[3]);
        expect(report).toEqual({
            ...fixed(chat),
            input: 6 + 8 + 5 + 5,
            sections: [{ kind: "history", tokens: 19 }],
            adjustment: 5,
            attributionExact: true,
            history: { total: 3, kept: 3, totalUser: 1, keptUser: 1, droppedTokens: 0 },
            trim: {
                headroom: 400 - (60 + 19),
                queue: [
                    { tokens: 6, kind: "message", user: false },
                    { tokens: 8, kind: "message", user: true },
                    { tokens: 5, kind: "message", user: false },
                ],
                perMessage: 3,
            },
        });
    });

    it("merges a system entry into a copy, so another chat range's occurrence of that entry keeps its text", async () => {
        const separator: PromptItem = { type: "plain", type2: "normal", text: "--", role: "user" };
        const { run } = contextAssembly({
            template: [CHAT_CARD, separator, CHAT_CARD],
            messages: [
                { chatId: "u1", data: "hello" },
                { chatId: "c1", data: "yo", role: "char" },
            ],
            promptSettings: { sendChatAsSystem: true },
        });
        const { texts } = await run();
        // The latest user turn starts its own entry; the reply after it merges into a copy of that entry.
        const range = ["assistant: Hi!", "user: hello\n\nassistant: yo"];
        expect(texts).toEqual([...range, "--", ...range]);
    });

    it.each([
        { name: "skips an empty chatML card", text: "", card: [] },
        { name: "skips a plain-text chatML card", text: "Be brief.", card: [] },
        {
            name: "sends a valid chatML card",
            text: "<|im_start|>system<|im_sep|>Be brief.<|im_end|>",
            card: ["Be brief."],
        },
    ])("$name", async ({ text, card }) => {
        const { run } = contextAssembly({
            messages: [{ chatId: "u1", data: "hello" }],
            template: [{ type: "chatML", text }, CHAT_CARD],
        });
        const { texts, report } = await run();
        expect(texts).toEqual([...card, "Hi!", "hello"]);
        // "Hi!" and "hello" are 6 + 8 tokens; "Be brief." is 9 + 3.
        expect(report.input).toBe(14 + card.length * 12);
        expect(report.adjustment).toBe(0);
    });

    it.each([
        {
            role: "char" as const,
            data: "The cat left a note. {{inlayeddata::cat}}{{inlay::dog}}{{inlayed::cow}}{{inlayeddata::note}}",
            reads: ["cat", "note"],
            content: "The cat left a note. [a note]",
            media: ["image of cat"],
        },
        {
            role: "user" as const,
            data: "The cat left a note. {{inlayeddata::cat}}{{inlay::dog}}{{inlayed::cow}}{{inlay::note}}",
            reads: ["cat", "dog", "cow", "note"],
            content: "The cat left a note. [a note]",
            media: ["image of cat", "image of dog", "image of cow"],
        },
    ])("strips the inlay markers of a $role message and keeps text equal to an inlay id", async (row) => {
        const readInlay = vi.fn<AssemblyHost["readInlay"]>(async (id) =>
            id === "note"
                ? { type: "caption", data: "a note" }
                : { type: "image", data: `image of ${id}`, width: 512, height: 512 },
        );
        const { run } = contextAssembly({
            messages: [{ chatId: "m", data: row.data, role: row.role }],
            maxContext: 4000,
            readInlay,
        });
        const { formated } = await run();
        const message = formated.find((entry) => entry.memo === "m")!;
        expect(message.content).toBe(row.content);
        expect(message.multimodals?.map(({ base64 }) => base64)).toEqual(row.media);
        expect(readInlay.mock.calls.map(([id]) => id)).toEqual(row.reads);
    });

    describe("the view screen instruction of a character in the inlay view", () => {
        const emotionImages = [
            ["happy", "happy.png"],
            ["sad", "sad.png"],
        ];
        /** What a normalized character without its own instructions holds for `viewScreen`. */
        const defaults = (viewScreen: string) =>
            normalizeCharacter({ viewScreen, inlayViewScreen: true } as Partial<character> as character).newGenData!;
        const emotionDefault = defaults("emotion").emotionInstructions.replace("{{slot}}", "happy, sad");
        const imageDefault = defaults("imggen").instructions;

        it.each([
            {
                name: "emotion, no newGenData",
                fields: { viewScreen: "emotion", emotionImages },
                sent: [emotionDefault],
            },
            {
                name: "emotion, an empty newGenData",
                fields: { viewScreen: "emotion", emotionImages, newGenData: {} },
                sent: [emotionDefault],
            },
            {
                name: "emotion, no emotionImages",
                fields: {
                    viewScreen: "emotion",
                    emotionImages: undefined,
                    newGenData: { emotionInstructions: "Pick one of [{{slot}}]." },
                },
                sent: ["Pick one of []."],
            },
            {
                name: "emotion, a blank instruction",
                fields: { viewScreen: "emotion", emotionImages, newGenData: { emotionInstructions: "" } },
                sent: [],
            },
            { name: "imggen, no newGenData", fields: { viewScreen: "imggen" }, sent: [imageDefault] },
            {
                name: "imggen, an empty newGenData",
                fields: { viewScreen: "imggen", newGenData: {} },
                sent: [imageDefault],
            },
            {
                name: "imggen, a blank instruction",
                fields: { viewScreen: "imggen", newGenData: { instructions: "" } },
                sent: [],
            },
        ])("$name", async ({ fields, sent }) => {
            const { run } = contextAssembly({
                messages: [{ chatId: "u1", data: "hello" }],
                template: [CHAT_CARD, { type: "postEverything" }],
                maxContext: 4000,
                character: { inlayViewScreen: true, newGenData: undefined, ...fields },
            });
            expect((await run()).texts).toEqual(["Hi!", "hello", ...sent]);
        });
    });

    it("reads each repeated asset path once per message and keeps module lookup behind character assets", async () => {
        const { host, run } = contextAssembly({
            maxContext: 1000,
            greeting: "",
            messages: [{ chatId: "photo", data: "{{asset_prompt::day}}{{assetprompt::day}}{{asset_prompt::night}}" }],
            character: { additionalAssets: [["day", "sun", "png"]] },
        });
        const modules = vi.spyOn(host, "moduleAssets").mockReturnValue([
            ["day", "shadow", "png"],
            ["night", "sun", "png"],
        ]);
        const read = vi.spyOn(host, "readAsset");
        const { formated } = await run();
        expect(formated[0].multimodals).toEqual(Array(3).fill({ type: "image", base64: "data:image/png;base64," }));
        expect({ reads: read.mock.calls.map(([path]) => path), lists: modules.mock.calls.length }).toEqual({
            reads: ["sun"],
            lists: 1,
        });
    });

    it("preserves original roles on an overlapping chat card when the other card sends history as system", async () => {
        const { run, chat } = contextAssembly({
            greeting: "",
            messages: [
                { chatId: "u", data: "hello" },
                { chatId: "a", data: "reply", role: "char" },
            ],
            promptSettings: { sendChatAsSystem: true },
            template: [CHAT_CARD, { type: "chat", rangeStart: 0, rangeEnd: "end", chatAsOriginalOnSystem: true }],
        });
        const before = structuredClone(chat.message);
        const { formated } = await run();
        expect(formated.map(({ role, content }) => ({ role, content }))).toEqual([
            { role: "system", content: "user: hello\n\nassistant: reply" },
            { role: "user", content: "hello" },
            { role: "assistant", content: "reply" },
        ]);
        formated[0].thoughts!.push("system-only thought");
        expect(formated[1].thoughts).toEqual([]);
        expect(chat.message).toEqual(before);
    });

    it.each([772, 766, 760, 720, 660])(
        "counts every removed occurrence of overlapping history and keeps the entries that fit in %i tokens",
        async (promptBudget) => {
            // The recheck keeps the response budget (`maxResponse` 10) free.
            const maxContext = promptBudget + 10;
            const depth = "d".repeat(650);
            const { run, host, counts } = contextAssembly({
                template: [CHAT_CARD, { type: "chat", rangeStart: 1, rangeEnd: 2 }],
                messages: [
                    { chatId: "old", data: "x".repeat(50) },
                    { chatId: "kept", data: "keep" },
                ],
                maxContext,
                character: { depth_prompt: { depth: 0, prompt: depth } },
            });
            // Before rechecking: greeting 6 + old 53 + kept 7 + depth 653 + old again 53 = 772.
            // Clearing the greeting and shared old entry removes 6 + 2 * 53, leaving exactly 660.
            const { generationInfo, formated, texts } = await run();
            expect(texts).toEqual(
                promptBudget === 772
                    ? ["Hi!", "x".repeat(50), "keep", "x".repeat(50), depth]
                    : promptBudget === 766
                      ? ["x".repeat(50), "keep", "x".repeat(50), depth]
                      : ["keep", depth],
            );
            expect(generationInfo.inputTokens).toBe(promptBudget >= 766 ? promptBudget : 660);
            expect(counts.mock.calls.filter(([entry]) => entry.memo === "old")).toHaveLength(1);
            expect(generationInfo.inputTokens).toBe(await countPromptTokens(host.tokenizer, formated));
        },
    );

    it("sendChatAsSystem: a merged entry carries every source and the recheck protects the latest user turn", async () => {
        const messages: Entry[] = [
            { chatId: "u1", data: "hello" },
            { chatId: "c1", data: "yo", role: "char" },
        ];
        const merged = contextAssembly({ messages, promptSettings: { sendChatAsSystem: true } });
        const a = await merged.run();
        // The latest user turn starts its own entry: "assistant: Hi!" (14 characters), then
        // "user: hello" + "\n\n" + "assistant: yo" (26 characters) merged into one entry.
        expect(a.texts).toEqual(["assistant: Hi!", "user: hello\n\nassistant: yo"]);
        expect(a.report).toEqual({
            ...fixed(merged.chat),
            input: 46,
            sections: [{ kind: "history", tokens: 19 }],
            adjustment: 27,
            attributionExact: true,
            history: { total: 3, kept: 3, totalUser: 1, keptUser: 1, droppedTokens: 0 },
            trim: {
                headroom: 400 - (60 + 19),
                queue: [
                    { tokens: 6, kind: "message", user: false },
                    { tokens: 8, kind: "message", user: true },
                    { tokens: 5, kind: "message", user: false },
                ],
                perMessage: 3,
            },
        });

        // The late depth prompt adds 403 tokens. The recheck drops the greeting entry (17) but keeps the latest
        // user turn's entry (29), so with the response (10) the total is 442.
        const { host } = contextAssembly({
            messages,
            maxContext: 420,
            promptSettings: { sendChatAsSystem: true },
            character: { depth_prompt: { depth: 0, prompt: "d".repeat(400) } },
        });
        const b = await assemblePrompt(host, {
            chatAdditonalTokens: 3,
            continue: false,
            generationId: "counting",
            stageTimings: { stage1Duration: 0, stage2Duration: 0 },
        });
        expect(b).toEqual({
            type: "error",
            error: "Error: The minimum required token is greater than the max context size.\n\nAt token rechecking. Required Tokens: 442",
        });
    });

    it("a recheck removal of traced messages leaves kept history; an untraced part makes it approximate", async () => {
        const traced = contextAssembly({
            messages: [
                { chatId: "old", data: "x".repeat(50) },
                { chatId: "kept", data: "keep" },
            ],
            maxContext: 700,
            character: { depth_prompt: { depth: 0, prompt: "d".repeat(650) } },
        });
        const a = await traced.run();
        // 6 + 53 + 7 + 653 = 719 > 700: the greeting (6) and `old` (53) are cleared, in order.
        expect(a.texts).toEqual(["keep", "d".repeat(650)]);
        expect(a.report).toEqual({
            ...fixed(traced.chat, 700),
            input: 660,
            sections: [{ kind: "history", tokens: 7 }],
            adjustment: 653,
            attributionExact: true,
            history: { total: 3, kept: 1, totalUser: 2, keptUser: 1, droppedTokens: 59 },
            // No ledger: the queue's first entries are no longer in the prompt, so they cannot be
            // displaced again.
        });

        // The depth lore merges into the systemized greeting. Its removal leaves the separate user turn intact.
        const untraced = contextAssembly({
            messages: [{ chatId: "u1", data: "hello" }],
            maxContext: 425,
            template: [
                { type: "chat", rangeStart: 0, rangeEnd: -1 },
                { type: "chat", rangeStart: -1, rangeEnd: "end", chatAsOriginalOnSystem: true },
            ],
            promptSettings: { sendChatAsSystem: true },
            character: { depth_prompt: { depth: 0, prompt: "d".repeat(400) } },
            lore: [
                {
                    entry: 0,
                    constant: false,
                    cacheable: true,
                    depth: 1,
                    pos: "depth",
                    prompt: "LORE",
                    role: "system",
                    order: 0,
                    tokens: 4,
                    priority: 0,
                    source: "lore",
                    inject: null,
                },
            ],
        });
        const b = await untraced.run();
        expect(b.texts).toEqual(["hello", "d".repeat(400)]);
        expect(b.report).toEqual({
            ...fixed(untraced.chat, 425),
            lore: { ...fixed(untraced.chat).lore, active: 1 },
            input: 411,
            sections: [
                { kind: "lorebook", tokens: 7 },
                { kind: "history", tokens: 8 },
            ],
            adjustment: 396,
            attributionExact: false,
            history: { total: 2, kept: 1, totalUser: 1, keptUser: 1, droppedTokens: 6 },
        });
    });

    it("an editRequest that changes the list makes attribution approximate and traces kept history by identity, id, then text", async () => {
        const messages: Entry[] = [
            { chatId: "a", data: "ok" },
            { chatId: "b", data: "ok" },
        ];
        const copy = (entry: OpenAIChat): OpenAIChat => JSON.parse(JSON.stringify(entry));
        const hook = async (editRequest: Options["editRequest"]) => {
            const assembly = contextAssembly({ messages, editRequest });
            return { ...(await assembly.run()), chat: assembly.chat };
        };
        const base = (chat: Chat) => ({ ...fixed(chat), attributionExact: false });
        const allKept = { total: 3, kept: 3, totalUser: 2, keptUser: 2, droppedTokens: 0 };
        const queue = [
            { tokens: 6, kind: "message" as const, user: false },
            { tokens: 5, kind: "message" as const, user: true },
            { tokens: 5, kind: "message" as const, user: true },
        ];

        // A deletion: the deleted message is not kept, and the ledger is gone with it.
        const deleted = await hook((list) => list.filter((entry) => entry.memo !== "a"));
        expect(deleted.texts).toEqual(["Hi!", "ok"]);
        expect(deleted.report).toEqual({
            ...base(deleted.chat),
            input: 11,
            sections: [{ kind: "history", tokens: 11 }],
            adjustment: 0,
            history: { total: 3, kept: 2, totalUser: 2, keptUser: 1, droppedTokens: 5 },
        });

        // A reorder of two equal texts: each entry keeps its own source (traced by identity).
        const reversed = await hook((list) => [...list].reverse());
        expect(reversed.texts).toEqual(["ok", "ok", "Hi!"]);
        expect(reversed.report).toEqual({
            ...base(reversed.chat),
            input: 16,
            sections: [{ kind: "history", tokens: 16 }],
            adjustment: 0,
            history: allKept,
            trim: { headroom: 400 - 76, queue, perMessage: 3 },
        });

        // Two copies of `b` in place of `a` and `b`: one stored message is kept, by its id.
        const doubled = await hook((list) => [list[0], copy(list[2]), copy(list[2])]);
        expect(doubled.report).toEqual({
            ...base(doubled.chat),
            input: 16,
            sections: [{ kind: "history", tokens: 11 }],
            adjustment: 5,
            history: { total: 3, kept: 2, totalUser: 2, keptUser: 1, droppedTokens: 5 },
        });

        // An in-place rewrite, and a name-only change: the same objects, no longer exact.
        const rewritten = await hook((list) => {
            list[1].content = "changed";
            return list;
        });
        expect(rewritten.texts).toEqual(["Hi!", "changed", "ok"]);
        expect(rewritten.report).toEqual({
            ...base(rewritten.chat),
            input: 6 + 10 + 5,
            sections: [{ kind: "history", tokens: 16 }],
            adjustment: 5,
            history: allKept,
            trim: { headroom: 400 - 76, queue, perMessage: 3 },
        });
        const renamed = await hook((list) => {
            list[1].name = "someone";
            return list;
        });
        expect(renamed.report).toMatchObject({ attributionExact: false, input: 16, history: allKept });

        // Copies of every entry (a Lua hook's round trip): the ids and the greeting's text trace them.
        const roundTrip = await hook((list) => list.map(copy));
        expect(roundTrip.report).toEqual({
            ...base(roundTrip.chat),
            input: 16,
            sections: [{ kind: "history", tokens: 16 }],
            adjustment: 0,
            history: allKept,
            trim: { headroom: 400 - 76, queue, perMessage: 3 },
        });

        // An entry with no source in place of both messages.
        const replaced = await hook((list) => [list[0], { role: "system", content: "injected" }]);
        expect(replaced.report).toEqual({
            ...base(replaced.chat),
            input: 6 + 11,
            sections: [{ kind: "history", tokens: 6 }],
            adjustment: 11,
            history: { total: 3, kept: 1, totalUser: 2, keptUser: 0, droppedTokens: 10 },
        });

        // The same list back: exact.
        const same = await hook((list) => list);
        expect(same.report).toMatchObject({ attributionExact: true, history: allKept });
    });

    it("the legacy path maps the main prompt and global note to sections and keeps lastChat in history", async () => {
        const { run, chat } = contextAssembly({
            template: null,
            db: { mainPrompt: "MAIN", globalNote: "NOTE!" },
            messages: [
                { chatId: "u1", data: "hello" },
                { chatId: "c1", data: "yo", role: "char" },
            ],
        });
        const { report, texts } = await run();
        expect(texts).toEqual(["MAIN", "Hi!", "hello", "yo", "NOTE!"]);
        expect(report).toEqual({
            ...fixed(chat),
            input: 7 + 6 + 8 + 5 + 8,
            // The empty description is counted (3) and then dropped from the prompt.
            sections: [
                { kind: "main", tokens: 7 },
                { kind: "globalNote", tokens: 8 },
                { kind: "description", tokens: 3 },
                { kind: "history", tokens: 19 },
            ],
            adjustment: -3,
            attributionExact: true,
            history: { total: 3, kept: 3, totalUser: 1, keptUser: 1, droppedTokens: 0 },
            trim: {
                headroom: 400 - (60 + 7 + 8 + 3 + 19),
                queue: [
                    { tokens: 6, kind: "message", user: false },
                    { tokens: 8, kind: "message", user: true },
                    { tokens: 5, kind: "message", user: false },
                ],
                perMessage: 3,
            },
        });
    });

    it.each<{
        case: string;
        preset?: Partial<botPreset>;
        character?: Record<string, unknown>;
        jailbreakToggle?: boolean;
    }>([
        { case: "the default order" },
        { case: "the jailbreak switched off", jailbreakToggle: false },
        {
            case: "sections moved and left out, with a section between the last message and the rest",
            preset: {
                formatingOrder: ["lorebook", "personaPrompt", "chats", "jailbreak", "lastChat", "main", "description"],
            },
        },
        {
            case: "role lines in the texts",
            preset: {
                mainPrompt: "Main\n@@user\nAsked\n@@@assistant\nAnswered\n",
                jailbreak: "@@assistant\nAgreed",
                globalNote: "Note\n@@assistant\nPrefill",
            },
        },
        {
            case: "the preprocessing texts and a character's own note",
            preset: { promptPreprocess: true, globalNote: "Preset note" },
            character: { replaceGlobalNote: "Own note, {{original}}" },
        },
        { case: "empty texts", preset: { mainPrompt: "", jailbreak: "", globalNote: "" } },
        {
            case: "role lines inside conditions that are off",
            preset: {
                mainPrompt: "Main\n{{#if 0}}\n@@user\nHidden\n{{/if}}\nEnd",
                globalNote: "Note\n{{#when::0}}\n@@assistant\nHidden\n{{/when}}\nLast",
            },
        },
    ])("sends from the first template what the preset sent without one: $case", async (row) => {
        const preset = normalizePreset({
            mainPrompt: " Main \n",
            jailbreak: "Jailbreak",
            globalNote: "Global note",
            ...row.preset,
        });
        const send = async (template: PromptItem[] | null) => {
            const { run, chat, host } = contextAssembly({
                template,
                db: {
                    mainPrompt: preset.mainPrompt,
                    jailbreak: preset.jailbreak,
                    globalNote: preset.globalNote,
                    formatingOrder: preset.formatingOrder,
                    promptPreprocess: preset.promptPreprocess,
                    additionalPrompt: "Act as the character.",
                    descriptionPrefix: "Description: ",
                    jailbreakToggle: row.jailbreakToggle ?? true,
                    personaPrompt: "Persona",
                },
                character: { desc: "A counter", ...row.character },
                lore: [
                    { entry: 0, prompt: "Lore", pos: "", role: "system", inject: null } as LoreActive,
                    { entry: 1, prompt: "Before", pos: "before_desc", role: "system", inject: null } as LoreActive,
                ],
                examples: "",
                messages: [
                    { chatId: "u1", data: "hello" },
                    { chatId: "c1", data: "yo", role: "char" },
                    { chatId: "u2", data: "go on" },
                ],
            });
            chat.note = "Author's note";
            host.personaPrompt = () => "Persona";
            const cbs = createNodeCbsEvaluator(host.db, { selectedCharID: 0 });
            host.parse = (text) => cbs.risuChatParser(text);
            const { formated } = await run();
            return formated.map(({ role, content }) => ({ role, content }));
        };
        const before = await send(null);
        expect(before.map(({ content }) => content).join("\n")).toContain("hello");
        expect(await send(templateFromTexts(preset, "Act as the character."))).toEqual(before);
    });

    it("keeps a condition around a role line whole in one item of the first template", () => {
        const mainPrompt = "Main\n{{#if 1}}{{// why}}\n@@user\nAsked\n{{/if}}\n@@assistant\nAnswered";
        expect(templateFromTexts({ ...normalizePreset({ mainPrompt }), formatingOrder: ["main"] }, "")).toEqual([
            {
                type: "plain",
                type2: "main",
                text: "Main\n{{#if 1}}{{// why}}\n@@user\nAsked\n{{/if}}",
                role: "system",
            },
            { type: "plain", type2: "normal", text: "Answered", role: "bot" },
        ]);
    });

    it("assembles without a template when a history reset leaves no greeting, marker, examples, or eligible messages", async () => {
        const { run } = contextAssembly({
            template: null,
            examples: "",
            character: { utilityBot: false },
            promptSettings: { trimStartNewChat: true },
            messages: [{ chatId: "reset", data: "discard this and the greeting", disabled: "allBefore" }],
            db: { mainPrompt: "MAIN" },
        });

        const { texts } = await run();
        expect(texts).toEqual(["MAIN"]);
    });

    it("a greeting index past the alternate greetings (one deleted after the chat chose it) sends the first message", async () => {
        const { run, chat } = contextAssembly({
            template: [CHAT_CARD],
            promptSettings: { trimStartNewChat: true },
            character: { alternateGreetings: ["Alt"] },
            messages: [{ chatId: "u1", data: "hello" }],
        });
        chat.fmIndex = 3;

        const { texts } = await run();
        expect(texts).toEqual(["Hi!", "hello"]);
    });

    // Claude 4.6 and later refuse a request that ends with the assistant's message. Earlier ones go on where it ends.
    it.each([
        ["dynamic_anthropic_claude-opus-5-5", true],
        ["dynamic_anthropic_claude-sonnet-4-6", true],
        ["dynamic_anthropic_claude-mythos-preview", true],
        ["dynamic_anthropic_claude-haiku-4-5-20251001", false],
        ["anthropic.claude-opus-4-6-v1", true],
        ["anthropic.claude-sonnet-4-5-20250929-v1:0", false],
        ["anthropic.claude-3-5-sonnet-20241022-v2:0", false],
        ["dynamic_google_gemini-3.5-flash", false],
    ])("a continue on %s asks for it in a message of its own: %s", async (aiModel, asks) => {
        const { run } = contextAssembly({
            messages: [
                { chatId: "u1", data: "hello" },
                { chatId: "c1", data: "yo", role: "char" },
            ],
            db: { aiModel },
        });
        const { texts } = await run({ continue: true, continueMessageId: "c1" });
        expect(texts.slice(2)).toEqual(asks ? ["yo", "[Continue the last response]"] : ["yo"]);
    });

    it("a continue records its target as the reply prefix and leaves that message out of the digest", async () => {
        const { run, chat } = contextAssembly({
            messages: [
                { chatId: "u1", data: "hello" },
                { chatId: "c1", data: "yo", role: "char" },
            ],
        });
        const without = (id: string) => historyDigest(chat.message.filter((message) => message.chatId !== id));
        const last = await run({ continue: true, continueMessageId: "c1" });
        expect(last.texts).toEqual(["Hi!", "hello", "yo", "[Continue the last response]"]);
        expect(last.report).toEqual({
            ...fixed(chat),
            historyDigest: without("c1"),
            input: 6 + 8 + 5 + 31,
            sections: [{ kind: "history", tokens: 19 }],
            adjustment: 31,
            attributionExact: true,
            history: { total: 3, kept: 3, totalUser: 1, keptUser: 1, droppedTokens: 0 },
            trim: {
                headroom: 400 - (60 + 19),
                queue: [
                    { tokens: 6, kind: "message", user: false },
                    { tokens: 8, kind: "message", user: true },
                    { tokens: 5, kind: "message", user: false },
                ],
                replyPrefix: { messageId: "c1", tokens: 5 },
                perMessage: 3,
            },
        });
        expect(last.report.historyDigest).not.toBe(historyDigest(chat.message));

        // An explicit target that is not the last message.
        const explicit = await run({ continue: true, continueMessageId: "u1" });
        expect(explicit.report.trim?.replyPrefix).toEqual({ messageId: "u1", tokens: 8 });
        expect(explicit.report.historyDigest).toBe(without("u1"));

        // A target no message has: no prefix, the whole history in the digest.
        const unknown = await run({ continue: true, continueMessageId: "gone" });
        expect(unknown.report.trim?.replyPrefix).toBeUndefined();
        expect(unknown.report.historyDigest).toBe(historyDigest(chat.message));

        // A plain send of the same chat.
        const plainSend = await run();
        expect(plainSend.report.trim?.replyPrefix).toBeUndefined();
        expect(plainSend.report.adjustment).toBe(0);
    });

    it("evaluates depth and reverse_depth lorebook CBS once per send and matches counted tokens", async () => {
        const { run, host, chat } = contextAssembly({
            lore: [
                {
                    entry: 0,
                    constant: false,
                    cacheable: true,
                    depth: 1,
                    pos: "depth",
                    prompt: "Depth count {{addvar::depthHits::1}}{{getvar::depthHits}}",
                    role: "system",
                    order: 0,
                    tokens: 13,
                    priority: 0,
                    source: "lore",
                    inject: null,
                },
                {
                    entry: 1,
                    constant: false,
                    cacheable: true,
                    depth: 1,
                    pos: "reverse_depth",
                    prompt: "Reverse count {{addvar::revHits::1}}{{getvar::revHits}}",
                    role: "system",
                    order: 1,
                    tokens: 15,
                    priority: 0,
                    source: "lore",
                    inject: null,
                },
            ],
            messages: [
                { chatId: "u1", data: "first" },
                { chatId: "c1", data: "second", role: "char" },
                { chatId: "u2", data: "third" },
            ],
        });
        chat.scriptstate = { $depthHits: "0", $revHits: "0" };
        host.db.characters = [{ ...host.owner, chats: [chat], chatPage: 0 }];
        const cbs = createNodeCbsEvaluator(host.db, { selectedCharID: 0 });
        host.parse = (text, arg) => cbs.risuChatParser(text, { ...arg, runVar: true });

        const { texts, formated, report } = await run();
        expect(texts).toContain("Depth count 1");
        expect(texts).toContain("Reverse count 1");
        expect(chat.scriptstate).toMatchObject({ $depthHits: "1", $revHits: "1" });
        expect(report.input).toBe(await countPromptTokens(host.tokenizer, formated));
    });
});
