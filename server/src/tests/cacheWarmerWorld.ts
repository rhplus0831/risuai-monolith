// One Claude chat behind the app's own cache warmer (not a test file itself). Its request carries every text of
// `TEXT` that the chat has, the fake provider reports cache use, and the helpers change the request's sources through
// the routes a person's tab uses. Importing it installs one clock for the whole file, which only moves forward: the
// warmer makes its interval once an app.
import { existsSync, mkdirSync, symlinkSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, expect, onTestFinished, vi } from "vitest";
import type { loreBook } from "../../../shared/database.ts";
import { LLMFormat } from "../../../shared/llm.ts";
import { encodeSecretPath } from "../../../shared/llmSecrets.ts";
import type { MemoryPage } from "../../../shared/structuredMemory.ts";
import { messageSourceHash } from "../data/memoryStore.ts";
import * as warmer from "../llm/claudeObserver.ts";
import { memoryFact, memoryRecords, writeMemory } from "./memoryFixtures.ts";
import {
    api,
    base,
    batch,
    claudeAnswer,
    cleanupOnce,
    deferred,
    epoch,
    job,
    type JobOptions,
    modelPresetId,
    patchPreset,
    patchProviders,
    personaId,
    presetId,
    profileId,
    type ProviderAnswer,
    type ProviderRecord,
    providerState,
    providerUrl,
    readChat,
    REPO_ROOT,
    requests,
    rootDir,
    runnerStore,
    seedCharacter,
    signer,
    single,
} from "./promptRunnerHarness.ts";

/** A warm request is due 4.5 minutes after the last one and looked for every 20 seconds: within 4:50. */
export const WARM_WAIT_MS = 5 * 60_000;
export const QUIET_WAIT_MS = 2 * WARM_WAIT_MS;
export const UNCACHED = { input_tokens: 5, output_tokens: 3 };

const CACHED = { ...UNCACHED, cache_creation_input_tokens: 128, cache_read_input_tokens: 64 };

/** The texts a request can carry here, each found nowhere else. */
export const TEXT = {
    lore: "LORE-CLOUD",
    keywordLore: "LORE-STORM",
    moduleLore: "LORE-MODULE",
    chatLore: "LORE-CHAT",
    condition: "MEMORY-CONDITION",
    fact: "MEMORY-FACT",
    identity: "MEMORY-IDENTITY",
    event: "MEMORY-EVENT",
    standing: "MEMORY-STANDING",
    summary: "HYPAV3-SUMMARY",
    persona: "PERSONA-TEXT",
    rules: "PRESET-RULES",
    reply: "MESSAGE-REPLY",
} as const;

const launched: Promise<void>[] = [];
const createObserver = warmer.createClaudeObserver;
let observer: warmer.ClaudeObserver;
/** The signal of the warm request that left last. */
export let warmSignal: AbortSignal;
vi.spyOn(warmer, "createClaudeObserver").mockImplementation(() => {
    observer = createObserver({
        now: () => Date.now(),
        fetchImpl: async (url, init) => {
            const settled = deferred<void>();
            launched.push(settled.promise);
            warmSignal = init!.signal!;
            try {
                const res = await fetch(url, init);
                // Read here, so that nothing is left to wait for on the wire once this settles.
                return new Response(await res.text(), { status: res.status });
            } finally {
                settled.resolve();
            }
        },
    });
    return observer;
});

beforeAll(() => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
});
afterAll(() => {
    vi.useRealTimers();
});
beforeEach(async () => {
    launched.length = 0;
    requests.length = 0;
    observer.reset();
    providerState.record = true;
    providerState.onRequest = null;
    answerWith();
    // The writer records only when a test asks for it.
    await memorySettings({ cadence: "manual" });
    await patchPreset("presets", presetId, {
        promptSettings: { trimStartNewChat: true, sendName: false, loreCacheMode: "split" },
        promptTemplate: [
            { type: "plain", type2: "normal", role: "system", text: TEXT.rules },
            { type: "persona" },
            { type: "description" },
            { type: "memory" },
            { type: "lorebook" },
            { type: "dynamic" },
            { type: "chat", rangeStart: 0, rangeEnd: "end" },
        ],
        regex: [],
    });
    await write("personas", (all) =>
        all.map((entry: any) => (entry.id === personaId ? { ...entry, personaPrompt: TEXT.persona } : entry)),
    );
    await patchProviders({
        useStreaming: false,
        halfStreaming: false,
        autoContinueChat: false,
        requestRetrys: 0,
        inlayErrorResponse: false,
        automaticCachePoint: true,
        claudeRetrivalCaching: true,
        claude1HourCaching: false,
        autofillRequestUrl: false,
        additionalParams: [],
        applyAdditionalParamsToAll: false,
    });
});

/**
 * Answers every Claude request with the reply and cache use, and what goes to the other connection (a translation, a
 * summary, a recording) with `other`.
 */
export function answerWith(other = "ok") {
    providerState.respond = ({ headers, body }) => {
        if (!headers["anthropic-version"]) return { json: { choices: [{ message: { content: other } }] } };
        return body.stream ? claudeStream(`${TEXT.reply}.`) : claudeAnswer(`${TEXT.reply}.`);
    };
}
/** Claude's own frames, its usage first, as the provider reports it. */
function claudeStream(text: string): ProviderAnswer {
    const events: Record<string, unknown>[] = [
        { type: "message_start", message: { role: "assistant", content: [], usage: CACHED } },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 3 } },
        { type: "message_stop" },
    ];
    return { sse: events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`) };
}

// What the warmer sends

const isWarm = ({ body }: ProviderRecord) => body.max_tokens === 10 && body.stream === false;
/** Lets promise chains that need no timer finish. */
async function turns(count = 20) {
    for (let turn = 0; turn < count; turn += 1) await new Promise<void>((resolve) => setImmediate(resolve));
}
/** Moves the clock by `ms` and returns the warm requests the provider got meanwhile, all answered. */
export async function warmsWithin(ms: number) {
    const [before, from] = [requests.length, launched.length];
    await vi.advanceTimersByTimeAsync(ms);
    for (let index = from; index < launched.length; index += 1) await launched[index];
    await turns();
    return requests.slice(before).filter(isWarm);
}
/** Where a request went, with which key, and which of the known texts are in it. */
export const seen = ({ url, headers, body }: ProviderRecord) => ({
    url,
    model: body.model,
    key: headers["x-api-key"],
    texts: Object.values(TEXT).filter((text) => JSON.stringify(body).includes(text)),
});
/** Moves the clock until a warm request waits at the provider for `release`. */
export async function heldWarm() {
    const before = launched.length;
    const release = hold();
    await vi.advanceTimersByTimeAsync(WARM_WAIT_MS);
    expect(launched).toHaveLength(before + 1);
    while (!requests.some(isWarm)) await turns(1);
    return {
        signal: warmSignal,
        release: async () => {
            release();
            await launched[before];
            await turns();
        },
    };
}
/** Holds every answer of the provider until the returned function runs. */
function hold() {
    const until = deferred<void>();
    providerState.onRequest = () => until.promise;
    return cleanupOnce(() => {
        providerState.onRequest = null;
        until.resolve();
    });
}
/** Runs `ask` while the provider holds its answer, and `during` before the answer is let go. */
export async function whileAsked(ask: () => Promise<unknown>, during: () => Promise<unknown>) {
    const before = requests.length;
    const release = hold();
    const asked = ask();
    asked.catch(() => {});
    try {
        while (requests.length === before) await Promise.race([turns(1), asked.then(() => turns(1))]);
        await during();
    } finally {
        release();
        await asked;
    }
}

// Stored state, changed as a person's tab changes it

const ok = ({ status, body }: { status: number; body: any }) => {
    expect(status, JSON.stringify(body)).toBe(200);
    return body;
};
export const post = async (url: string, body: unknown) =>
    ok(await api(url, { method: "POST", body: JSON.stringify(body) }));
export const readRecord = async (kind: string, id = "main") =>
    (await post("/api/resources/read", { refs: [{ kind, id }] })).items[0] as { revision: string; data: any };
export async function write(kind: string, change: (data: any) => unknown, id = "main") {
    const { revision, data } = await readRecord(kind, id);
    ok(await batch({ ops: [{ kind, id, baseRevision: revision, data: change(data) }] }));
}
export async function chatOps(chaId: string, ...ops: Record<string, unknown>[]) {
    const { revision } = await readChat(chaId);
    ok(await batch({ chats: [{ characterId: chaId, chatId: "k", baseRevision: revision, ops }] }));
}
export async function writeSecret(path: Parameters<typeof encodeSecretPath>[0], value: string | null) {
    const url = `/api/llm-secrets/${encodeSecretPath(path)}`;
    const baseRevision = (await single("llmSecrets")).revision;
    ok(
        value === null
            ? await api(`${url}?baseRevision=${encodeURIComponent(baseRevision)}`, { method: "DELETE" })
            : await api(url, { method: "PUT", body: JSON.stringify({ value, baseRevision }) }),
    );
}
export const writeKey = (id: string, value: string | null) =>
    writeSecret({ kind: "entry", field: "credentials", id }, value);
/** Settings of Structured Memory, or of HypaV3 itself, in the selected memory preset. */
export const memorySettings = (structured: Record<string, unknown>, hypaV3: Record<string, unknown> = {}) =>
    write("hypaV3Presets", (data) => ({
        ...data,
        items: data.items.map(({ settings, ...item }: any) => ({
            ...item,
            settings: { ...settings, ...hypaV3, structured: { ...settings.structured, ...structured } },
        })),
    }));
const memoryUrl = (chaId: string) => `/api/memory/structured/${chaId}/k`;
/** A page as the memory panel reads it. */
export const readPage = async (chaId: string, id: string) =>
    ok(await api(`${memoryUrl(chaId)}/records/pages/${id}`)).data as MemoryPage;
/** One person's edit in the memory panel. */
export async function editMemory(chaId: string, edit: Record<string, unknown>) {
    const { revision } = ok(await api(memoryUrl(chaId)));
    await post(`${memoryUrl(chaId)}/edits`, { revision, edit });
}
export async function trashPage(chaId: string, pageId: string) {
    const { revision } = ok(await api(memoryUrl(chaId)));
    await post(`${memoryUrl(chaId)}/page-tools`, { revision, tool: { kind: "trash", pageId } });
}
/** Moves the chat, which must not be its character's last, or the character to the trash, or back. */
export async function trash(kind: "chat" | "character", chaId: string, action: "trash" | "restore" = "trash") {
    if (kind === "chat" && action === "trash") {
        const chat = { id: "other", name: "Other", fmIndex: -1, message: [], note: "", localLore: [] };
        const ops = [{ op: "create", chat }];
        ok(await batch({ chats: [{ characterId: chaId, chatId: "other", baseRevision: null, ops }] }));
    }
    const revision =
        kind === "chat"
            ? runnerStore.chatRevision(chaId, "k")
            : runnerStore.listRevisions().resources.find((one) => one.kind === "characters" && one.id === chaId)!
                  .revision;
    await post(`/api/${kind}-trash/${action}`, {
        characterId: chaId,
        ...(kind === "chat" ? { chatId: "k" } : {}),
        revision,
    });
}

// The chat

const lore = (id: string, content: string, key = "") =>
    ({
        id,
        comment: id,
        key,
        secondkey: "",
        mode: "normal",
        selective: false,
        alwaysActive: !key,
        content,
        insertorder: 100,
    }) satisfies loreBook;
export const CLOUD = lore("cloud", TEXT.lore);
const FIRST = { role: "user" as const, chatId: "u", data: "Morning." };

export type World = { chaId: string; module: string; connection: string; key: string };
let worlds = 0;
/**
 * A chat whose request carries lore of its character, of a module and of its own, a memory page with an identity, a
 * condition and a relationship, a fact and an event, on a connection of its own with a named key. `laterTurns` more
 * exchanges stand behind the message the event was recorded from.
 */
export async function setUp(profile: Record<string, unknown> = {}, laterTurns = 0): Promise<World> {
    const n = ++worlds;
    const [connection, key, module] = [`connection-${n}`, `key-${n}`, `module-${n}`];
    await write("credentials", (all) => [
        ...all,
        ...[key, `${key}-other`].map((id) => ({ id, name: id, type: "custom" })),
    ]);
    await writeKey(key, `fake-${key}`);
    await write("modelProfiles", (all) => [
        ...all,
        {
            ...all.find((entry: any) => entry.id === profileId),
            id: connection,
            name: connection,
            credentialId: key,
            maxContext: 50_000,
            customAPIFormat: LLMFormat.Anthropic,
            customProxyRequestModel: "model",
            ...profile,
        },
    ]);
    await patchPreset("modelPresets", modelPresetId, { mainSlot: { profileId: connection } });
    await write("modules", (all) => [
        ...(all ?? []),
        { id: module, name: module, description: "", lorebook: [lore(`${module}-lore`, TEXT.moduleLore)] },
    ]);
    const later = Array.from({ length: laterTurns }, (_, turn) => [
        { role: "char", chatId: `c${turn}`, data: "Answer." },
        { role: "user", chatId: `u${turn}`, data: "Line." },
    ]).flat();
    const chaId = await seedCharacter({
        name: "Ada",
        messages: [FIRST, ...later],
        chat: {
            memoryEnabled: true,
            memoryMode: "structuredMemory",
            modules: [module],
            localLore: [lore("chat-lore", TEXT.chatLore)],
        },
        extra: {
            globalLore: [lore("harbor", "Harbor"), CLOUD, lore("storm", TEXT.keywordLore, "rain")],
            loreSettings: { scanDepth: 1, tokenBudget: 5000 },
        },
    });
    const written = { provenance: [], sources: [], locked: false, updatedAt: 1 };
    const page = (id: string, title: string): MemoryPage => ({
        ...memoryRecords([id], title).pages[0],
        type: "character",
        contextMode: "always",
        sections: [],
        relationships: [],
    });
    writeMemory(runnerStore, chaId, "k", {
        pages: [
            {
                ...page("ada", "Ada"),
                sections: [{ heading: "identity", body: TEXT.identity, ...written }],
                entries: [{ id: "condition", slot: "condition", label: "arm", text: TEXT.condition, ...written }],
            },
            page("bob", "Bob"),
        ],
        facts: [{ ...memoryFact("fact", TEXT.fact), subjectPageId: "ada" }],
        events: [
            {
                ...memoryRecords(["event"], TEXT.event).events[0],
                pinned: true,
                sources: [{ messageId: "u", index: 0, hash: messageSourceHash(FIRST) }],
            },
        ],
    });
    await editMemory(chaId, {
        kind: "relationshipAdd",
        pageId: "ada",
        target: { kind: "page", pageId: "bob" },
        standing: TEXT.standing,
    });
    return { chaId, module, connection, key };
}

/** The same chat on HypaV3, its context too small for the history: one summary stands for the first turns. */
export async function setUpHypaV3() {
    const world = await setUp({ maxContext: 500 }, 44);
    await write("characters", (data) => ({ ...data, supaMemory: true, globalLore: [] }), world.chaId);
    const covered = ["u", ...Array.from({ length: 40 }, (_, turn) => [`c${turn}`, `u${turn}`]).flat()];
    const summaries = [{ text: TEXT.summary, chatMemos: covered, isImportant: true }];
    await chatOps(world.chaId, { op: "meta", set: { memoryMode: "hypaV3", hypaV3Data: { summaries }, localLore: [] } });
    return world;
}

/** Lets a catalogue Claude model, which takes the provider's default key, reach the fake provider. */
export function routeAnthropic() {
    // It counts with Claude's own tokenizer, which the harness's empty root lacks.
    const tokenizers = path.join(rootDir, "server", "assets", "token");
    if (!existsSync(tokenizers)) {
        mkdirSync(path.dirname(tokenizers), { recursive: true });
        symlinkSync(path.join(REPO_ROOT, "server", "assets", "token"), tokenizers);
    }
    const real = globalThis.fetch;
    const spy = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation((input, init) =>
            real(String(input) === "https://api.anthropic.com/v1/messages" ? providerUrl : input, init),
        );
    onTestFinished(() => spy.mockRestore());
}

// Requests

/** Awaits what a stream or a zero-delay timer carries, with the timers due now run and the clock left alone. */
export async function onTheWire<T>(ask: () => Promise<T>): Promise<T> {
    let open = true;
    const asked = ask().finally(() => (open = false));
    asked.catch(() => {});
    while (open) {
        await vi.advanceTimersByTimeAsync(0);
        await turns(1);
    }
    return asked;
}
export async function send(chaId: string, input = "Hello.", options?: JobOptions) {
    const { terminal } = await onTheWire(() => job("send", chaId, { input }, options));
    expect(terminal, JSON.stringify(terminal)).toMatchObject({ type: "done", messageId: expect.any(String) });
}
/** Sends, then lets one interval pass with nothing changed: the one warm request, before anything is taken back. */
export async function sendAndWarm(chaId: string, input?: string) {
    await send(chaId, input);
    const warms = await warmsWithin(WARM_WAIT_MS);
    expect(warms).toHaveLength(1);
    return seen(warms[0]);
}
/** Asks an out-of-character question at the chat's last message and waits for the answer. */
export async function askOoc(chaId: string) {
    const anchorMessageId = (await readChat(chaId)).data.message.at(-1).chatId;
    const exchange = { id: "q", segment: "s", anchorMessageId, question: "Why?", time: Date.now() };
    await chatOps(chaId, { op: "meta", merge: { oocLog: { q: exchange } } });
    const context = {
        presetId,
        modelPresetId,
        personaId,
        selectedPersonaId: personaId,
        selectedCharacterId: chaId,
        speakerId: null,
        mainModel: { imageInput: false },
        tokenizer: {
            aiModel: "reverse_proxy",
            currentPluginProvider: "",
            modelTokenizer: 1,
            pluginTokenizer: "none",
            customTokenizer: "tik",
            googleClaudeTokenizing: false,
            useTokenizerCaching: false,
        },
    };
    const question = { characterId: chaId, chatId: "k", oocExchangeId: "q", clientId: "tab", mode: "model", context };
    const headers = {
        "risu-auth": await signer.jwt(),
        "x-resource-epoch": epoch,
        "content-type": "application/json",
    };
    const text = await onTheWire(async () => {
        const res = await fetch(`${base}/api/ooc/answer`, { method: "POST", headers, body: JSON.stringify(question) });
        return res.text();
    });
    expect(text).toContain(TEXT.reply);
}
