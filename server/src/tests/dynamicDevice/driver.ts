// The driver of the dynamic section test device: seeds one world, performs each action through the entry point a
// person's client uses, and returns every request with its action. It never says what a request should hold.
//
// A test file that imports it gets one listening server, one fake clock and one fake provider, set up before the
// first test. Sequences run one after another; each has its own character and chat, and starts from settings it
// writes itself, so nothing of the one before it is read.
import { afterAll, beforeAll, vi } from "vitest";
import { extractCardSnapshot } from "../../../../shared/characterVersions.ts";
import { type DynamicCompactionPreview, DYNAMIC_COMPACTION_PATH } from "../../../../shared/dynamicCompaction.ts";
import type { ContextReport } from "../../../../shared/contextReport.ts";
import type { loreBook } from "../../../../shared/database.ts";
import type { GenerationPreviewResult } from "../../../../shared/jobs.ts";
import { LLMFormat } from "../../../../shared/llm.ts";
import type { MemoryPage } from "../../../../shared/structuredMemory.ts";
import { messageSourceHash } from "../../data/memoryStore.ts";
import { changeEntry, type PageChanges } from "../../prompt/memory/structured/pages.ts";
import { memoryRecords, writeMemory } from "../memoryFixtures.ts";
import * as harness from "../promptRunnerHarness.ts";
import {
    api,
    batch,
    claudeAnswer,
    job,
    modelPresetId,
    patchPreset,
    patchProviders,
    presetId,
    profileId,
    type ProviderAnswer,
    providerState,
    seedCharacter,
    single,
} from "../promptRunnerHarness.ts";
import {
    abandonJobs,
    asOoc,
    type Collecting,
    createRecorder,
    DeviceError,
    installObserver,
    isAbandoned,
    isWarm,
    labelRequests,
    type Recorder,
    renewObserver,
    settleWarmRequests,
    stampFetch,
} from "./recorder.ts";
import { editedTag, messageTag, questionTag } from "./reader.ts";
import type {
    Action,
    ActionType,
    ItemId,
    Layout,
    LoreSeed,
    LoreSlot,
    Outcome,
    PageSlot,
    RecordSeed,
    ReplyScript,
    RequestRecord,
    RunOptions,
    RunSequence,
    Sequence,
    WarmAnswer,
} from "./types.ts";

/** The character of the last sequence, for a fixed case that goes on by itself after it. */
export let lastCharacterId = "";

export { DeviceError } from "./recorder.ts";

/** Where the first sequence starts. Time only moves forward, ten minutes from each sequence to the next. */
export const DEVICE_START = Date.UTC(2030, 0, 1);
/** What the chat says, before the message's own tag, when a send names no keyword, and what an OOC question asks. */
export const QUIET = "quiet";
/** What the provider answers to the n-th request of a sequence: a rerolled reply is another text. */
const replyText = (n: number) => `Reply ${n}.`;
export const QUESTION = "Where are we now?";
const TICK = 20_000;
const MINUTE = 60_000;
const REAL_WAIT = 30_000;
/** How long, in real time, what a failed sequence left running may take to end. */
const RECOVERY_WAIT = 20_000;
const CONNECTION_B = "device-connection-b";
const CREDENTIAL = "device-key";
const MODULE = "device-module";
const TOOLS = "device-tools";
const NOTE_HEADING = "overview";

installObserver();

const countLength = async (text: string) => text.length;
/** One token is one character. The counter belongs to the server, so a restart needs it again. */
function countCharacters() {
    vi.spyOn(harness.runnerTokens, "count").mockImplementation(countLength);
    vi.spyOn(harness.runnerTokens, "countLocal").mockImplementation(countLength);
}

/** The prompt template of each layout (format sheet W-1 for `front`). */
const TEMPLATES: Record<Layout, object[]> = {
    front: [
        { type: "memory" },
        { type: "lorebook" },
        { type: "dynamic" },
        { type: "chat", rangeStart: 0, rangeEnd: "end" },
    ],
    shipped: [
        { type: "memory" },
        { type: "lorebook" },
        { type: "chat", rangeStart: 0, rangeEnd: -1 },
        { type: "dynamic" },
        { type: "chat", rangeStart: -1, rangeEnd: "end" },
    ],
};
/** The layout the stored preset has. */
let stored: Layout = "front";
async function useLayout(layout: Layout) {
    if (layout === stored) return;
    await patchPreset("presets", presetId, { promptTemplate: TEMPLATES[layout] });
    stored = layout;
}

/** Boots the server again on the device's clock, with the test's counter and labels. */
async function freshServer() {
    await harness.restartServer();
    labelRequests();
    countCharacters();
}

const fail = (what: string, res: { status: number; body: unknown }) => new DeviceError(what, [res.status, res.body]);
/** Replaces whole records in one batch. */
async function putAll(changes: Record<string, (data: any) => unknown>) {
    const ops = [];
    for (const [kind, change] of Object.entries(changes)) {
        const { revision, data } = await single(kind);
        ops.push({ kind, id: "main", baseRevision: revision ?? null, data: change(data) });
    }
    const res = await batch({ ops });
    if (res.status !== 200) throw fail(`settings ${Object.keys(changes)}`, res);
}

beforeAll(async () => {
    await patchPreset("presets", presetId, {
        promptSettings: { trimStartNewChat: true, sendName: false, loreCacheMode: "split" },
        promptTemplate: TEMPLATES.front,
        regex: [],
    });
    await putAll({
        hypaV3Presets: (data) => ({
            ...data,
            items: data.items.map((item: any) => ({
                ...item,
                settings: { ...item.settings, structured: { ...item.settings.structured, cadence: "manual" } },
            })),
        }),
        credentials: () => [{ id: CREDENTIAL, name: "Device key", type: "custom" }],
    });
    stampFetch();
    providerState.record = true;
    vi.useFakeTimers({
        now: DEVICE_START,
        toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"],
    });
    // The server the harness booted holds the real clock wherever it took `Date.now` at its start.
    await freshServer();
}, 60_000);
afterAll(() => {
    providerState.record = false;
    providerState.respond = null;
    vi.useRealTimers();
});

/** Moves the clock in steps of one observer check, each waiting for the warm request it started. */
async function moveClock(ms: number) {
    for (let left = ms; left > 0; left -= TICK) {
        await vi.advanceTimersByTimeAsync(Math.min(left, TICK));
        await settleWarmRequests();
    }
}

// An OOC answer always streams. Whole frames at once: no timer of the provider waits on the fake clock.
const frame = (data: unknown, event?: string) =>
    `${event ? `event: ${event}\n` : ""}data: ${typeof data === "string" ? data : JSON.stringify(data)}\n\n`;
const openaiStream = (content: string) => [frame({ choices: [{ delta: { content } }] }), frame("[DONE]")];
const claudeStream = (text: string) => {
    const { usage, ...message } = claudeAnswer(text).json as Record<string, any>;
    return [
        { type: "message_start", message: { ...message, content: [], stop_reason: null, usage } },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: usage.output_tokens } },
        { type: "message_stop" },
    ].map((data) => frame(data, data.type));
};

/**
 * Waits for a streamed route answer. The HTTP adapter lets a zero-delay timer pass between a stream's first chunks,
 * so the timers due now are run, without moving the clock, until the answer is whole.
 */
async function whileStreaming<T>(run: () => Promise<T>): Promise<T> {
    let open = true;
    const answer = run().finally(() => (open = false));
    // A failure is reported by the return below; this keeps it handled until then.
    answer.catch(() => {});
    while (open) {
        await vi.advanceTimersByTimeAsync(0);
        await new Promise((resolve) => setImmediate(resolve));
    }
    return answer;
}

/** What a request record keeps of the context report. */
function reported({ dynamicSection, lore, memory }: ContextReport): Pick<RequestRecord, "report" | "meter"> {
    const dynamic = memory?.kind === "structuredMemory" ? (memory.dynamic ?? null) : 0;
    return {
        ...(dynamicSection ? { report: dynamicSection } : {}),
        ...(lore.cache ? { meter: { lore: lore.cache.tail, memory: dynamic } } : {}),
    };
}

type Step = Omit<Outcome, "index" | "at">;
const applied: Step = { result: "applied" };
const skipped = (detail: string): Step => ({ result: "skipped", detail });
const refused = (detail: string): Step => ({ result: "refused", detail });
/** What a route answered, as an outcome. */
const answered = ({ status, body }: { status: number; body: any }): Step =>
    status === 200 ? applied : refused(`HTTP ${status} ${body?.reason ?? body?.error ?? ""}`.trim());

type Lore = {
    seed: LoreSeed;
    text: string;
    comment: string;
    live: boolean;
    off: boolean;
    /** The text carries `@@depth 0`. */
    atDepth?: boolean;
    /** The entry's keyword while a person has it always active. */
    keyword?: string;
};
type Page = { id: string; live: boolean };
type Memory = { page: PageSlot; part: RecordSeed["part"]; label?: string; id?: string; live: boolean };

const providerOrigin = () => new URL(harness.providerUrl).origin;
const connectionUrl = (which: "A" | "B") =>
    which === "A" ? harness.providerUrl : `${providerOrigin()}/b/v1/chat/completions`;
const connectionOf = (url: string): "A" | "B" => (url.startsWith("/b/") ? "B" : "A");

async function setKey(value: string) {
    const { revision: baseRevision } = await single("llmSecrets");
    const path = `/api/llm-secrets/credentials/~${CREDENTIAL}/key`;
    return value
        ? api(path, { method: "PUT", body: JSON.stringify({ value, baseRevision }) })
        : api(`${path}?baseRevision=${encodeURIComponent(baseRevision)}`, { method: "DELETE" });
}
const selectConnection = (which: "A" | "B", auxiliaryStays = false) => {
    const slot = (id: "A" | "B") => ({ profileId: id === "A" ? profileId : CONNECTION_B });
    const subSlot = slot(auxiliaryStays ? "A" : which);
    return patchPreset("modelPresets", modelPresetId, { mainSlot: slot(which), subSlot });
};
/** Every marker a sequence can put into a request. */
const markersOf = (sequence: Sequence) => new Set(JSON.stringify(sequence).match(/Mk[0-9a-z]{4}x/g) ?? []);

/** Requests that commit no section of the chat. */
const NO_ROUND: ReadonlySet<string> = new Set(["warm", "ooc", "memoryWriter", "translation"]);

/** A test that ran out of time goes on by itself while the next one runs: its sequence has to end there. */
class SupersededError extends DeviceError {
    constructor() {
        super("another sequence was started before this one ended");
        this.name = "SupersededError";
    }
}

class Run {
    private readonly front = new Set<string>();
    private readonly recorder: Recorder;
    private readonly lore = new Map<LoreSlot, Lore>();
    private readonly pages = new Map<PageSlot, Page>();
    private readonly memory = new Map<ItemId, Memory>();
    private readonly outcomes: Outcome[] = [];
    /** The reply that ends the span of each send, by the send's index. */
    private readonly replies = new Map<number, string>();
    private readonly uses: (script: ReplyScript) => boolean;
    private readonly claude: boolean;
    private readonly hasMemory: boolean;
    private characterId = "";
    private chatRevision = "";
    private trashed = { chat: false, character: false };
    private connection: "A" | "B" = "A";
    private module: "none" | "on" | "off" = "none";
    private version: { at: "A" | "B"; id: string } | null = null;
    /** The request the fresh pair would repeat, while nothing happened since that it could read. */
    private repeatable: RequestRecord | null = null;
    /** A variable was set after the last send: a second reroll restores the value from before the reply. */
    private variableSet = false;
    private script: ReplyScript = "ok";
    private warmAnswer: WarmAnswer | undefined;
    /** Replies the provider has given, warm requests left out. */
    private replied = 0;
    /** Another sequence was started before this one ended: it may do nothing more. */
    superseded = false;
    /** Virtual time the next first answer takes. */
    private takesMs = 0;
    /** The request whose report each stored reply holds. A reroll keeps the reply's id. */
    private readonly reports = new Map<string, RequestRecord>();
    private answers = 0;

    private readonly sequence: Sequence;
    private readonly jobLimitMs: number;

    constructor(sequence: Sequence, { jobLimitMs = REAL_WAIT }: RunOptions) {
        this.sequence = sequence;
        this.jobLimitMs = jobLimitMs;
        this.recorder = createRecorder(
            this.front,
            connectionOf,
            markersOf(sequence),
            sequence.world.layout ?? "front",
        );
        const { world, actions } = sequence;
        this.uses = (script) => actions.some((action) => action.type === "send" && action.reply === script);
        this.claude = world.format === "claude";
        this.hasMemory = world.pages.length > 0 || actions.some(({ type }) => type === "seedEvent");
    }

    // The world

    private async settings() {
        const { world } = this.sequence;
        const modules = [
            ...(world.lore.some(({ home }) => home === "module")
                ? [{ id: MODULE, name: "Device module", description: "", lorebook: this.entries("module") }]
                : []),
            ...(this.uses("toolCall")
                ? [{ id: TOOLS, name: "Dice", description: "", mcp: { url: "internal:dice" } }]
                : []),
        ];
        const connection = (base: any, which: "A" | "B") => ({
            ...base,
            ...(which === "B" ? { id: CONNECTION_B, name: "B" } : {}),
            forceReplaceUrl: connectionUrl(which),
            customProxyRequestModel: which === "A" ? "m" : "m-b",
            customAPIFormat: this.claude ? LLMFormat.Anthropic : LLMFormat.OpenAICompatible,
            credentialId: CREDENTIAL,
            maxContext: 200_000,
            assumedCacheMinutes: world.assumedCacheMinutes,
            dynamicCompaction: world.policy,
        });
        await putAll({
            modelProfiles: (all: any[]) => {
                const base = all.find(({ id }) => id === profileId);
                return [connection(base, "A"), connection(base, "B")];
            },
            modules: () => modules,
        });
        await useLayout(world.layout ?? "front");
        await selectConnection("A");
        const key = await setKey(world.credential);
        if (key.status !== 200) throw fail("the credential", key);
        await patchProviders({
            useStreaming: false,
            halfStreaming: false,
            inlayErrorResponse: false,
            autoContinueChat: this.uses("unpunctuated"),
            requestRetrys: this.uses("rejected") || this.uses("http500") ? 1 : 0,
            minResponseLengthModel: this.uses("rejected") ? 4 : 0,
            automaticCachePoint: this.claude,
            claudeRetrivalCaching: world.warming,
            claude1HourCaching: false,
        });
    }

    async seed() {
        const { world } = this.sequence;
        for (const seed of world.lore) this.addLore(seed);
        await this.settings();
        const usesModule = world.lore.some(({ home }) => home === "module");
        this.module = usesModule ? "on" : "none";
        this.characterId = await seedCharacter({
            name: "Zed",
            chat: {
                ...(this.hasMemory ? { memoryEnabled: true, memoryMode: "structuredMemory" } : {}),
                scriptstate: Object.fromEntries(Object.entries(world.vars).map(([name, value]) => [`$${name}`, value])),
                modules: this.modules(),
            },
            extra: {
                globalLore: this.entries("character"),
                loreSettings: { scanDepth: 1, tokenBudget: world.loreBudget ?? 100_000 },
            },
        });
        lastCharacterId = this.characterId;
        await this.readRevision();
        if (world.versionB) await this.seedVersion(world.versionB);
        const rest: [PageSlot, RecordSeed][] = [];
        for (const { slot, title, kind, records } of world.pages) {
            const first = records.find(({ part }) => part === "currentState" || part === "identity" || part === "note");
            if (!first) throw new DeviceError(`page ${slot} has no text to be created with`);
            const heading = kind === "note" ? NOTE_HEADING : first.part;
            const made = await this.memoryRoute("page-tools", {
                tool: { kind: "create", type: kind, title, heading, body: first.text },
            });
            if (made.status !== 200) throw fail(`page ${slot}`, made);
            const id = made.body.data.id as string;
            this.pages.set(slot, { id, live: true });
            this.remember(slot, first);
            const mode = await this.edit({ kind: "page", pageId: id, contextMode: "always" });
            if (mode.status !== 200) throw fail(`page ${slot}`, mode);
            for (const record of records) if (record !== first) rest.push([slot, record]);
        }
        for (const [slot, record] of rest) {
            const step = await this.addRecord(slot, record);
            if (step.result !== "applied") throw new DeviceError(`record ${record.item}`, step);
        }
    }

    private async seedVersion(changes: NonNullable<Sequence["world"]["versionB"]>) {
        const stored = await this.character();
        const id = `${this.characterId}-b`;
        const globalLore = [...this.lore.values()]
            .filter(({ seed }) => seed.home === "character" && changes[seed.slot] !== null)
            .map((lore) => {
                const changed = changes[lore.seed.slot];
                if (changed && lore.seed.activation === "always") this.front.add(changed.marker);
                return this.entry(changed ? { ...lore, text: changed.text } : lore);
            });
        const card = { ...extractCardSnapshot(stored.data), globalLore };
        const meta = { id, label: "B", characterVersion: "", createdAt: 1 };
        const res = await batch({
            ops: [
                {
                    kind: "characterVersions",
                    id,
                    baseRevision: null,
                    data: { id, characterId: this.characterId, label: "B", createdAt: 1, card },
                },
                {
                    kind: "characters",
                    id: this.characterId,
                    baseRevision: stored.revision,
                    data: { ...stored.data, versions: [meta] },
                },
            ],
        });
        if (res.status !== 200) throw fail("the second character version", res);
        this.version = { at: "A", id };
    }

    // Lore

    private addLore(seed: LoreSeed) {
        this.lore.set(seed.slot, { seed, text: seed.text, comment: seed.comment, live: true, off: false });
        if (seed.activation === "always") this.front.add(seed.marker);
    }
    private content({ seed, text, atDepth }: Lore): string {
        const target = seed.injectInto && this.lore.get(seed.injectInto);
        const rules = [
            ...(target ? [`@@inject_lore ${target.seed.comment}`] : []),
            ...(seed.fleeting ? ["@@activate_only_after 1"] : []),
            ...(atDepth ? ["@@depth 0"] : []),
        ];
        return [...rules, text].join("\n");
    }
    private entry(lore: Lore): loreBook {
        const { id, activation } = lore.seed;
        return {
            id,
            comment: lore.comment,
            key: activation === "always" ? "" : activation.keyword,
            secondkey: "",
            mode: "normal",
            selective: false,
            alwaysActive: activation === "always",
            content: this.content(lore),
            insertorder: 100,
        };
    }
    private readonly entries = (home: LoreSeed["home"]) =>
        [...this.lore.values()].filter((lore) => lore.live && lore.seed.home === home).map((lore) => this.entry(lore));
    private async character() {
        const read = await api("/api/resources/read", {
            method: "POST",
            body: JSON.stringify({ refs: [{ kind: "characters", id: this.characterId }] }),
        });
        const stored = read.body?.items?.[0];
        if (!stored) throw fail("the character cannot be read", read);
        return stored as { revision: string; data: any };
    }
    /** Changes one entry of the stored lorebook, found by its id and its text (a twin may share the id). */
    private async writeLore(lore: Lore, change: (stored: loreBook) => loreBook[]): Promise<Step> {
        const { id } = lore.seed;
        const content = this.content(lore);
        let found = 0;
        const edit = (all: loreBook[]) =>
            all.flatMap((stored) =>
                stored.id === id && stored.content === content && !found++ ? change(stored) : [stored],
            );
        const step = await this.writeBook(lore.seed.home, edit);
        if (!found) throw new DeviceError(`lore ${lore.seed.slot} is not stored as the driver wrote it`);
        return step;
    }
    private async writeBook(home: LoreSeed["home"], edit: (all: loreBook[]) => loreBook[]): Promise<Step> {
        if (home === "module") {
            const { revision, data } = await single("modules");
            const next = data.map((m: any) => (m.id === MODULE ? { ...m, lorebook: edit(m.lorebook ?? []) } : m));
            return answered(
                await batch({ ops: [{ kind: "modules", id: "main", baseRevision: revision, data: next }] }),
            );
        }
        const { revision, data } = await this.character();
        const next = { ...data, globalLore: edit(data.globalLore) };
        const op = { kind: "characters", id: this.characterId, baseRevision: revision, data: next };
        return answered(await batch({ ops: [op] }));
    }
    private editable(slot: LoreSlot): Lore | Step {
        const lore = this.lore.get(slot);
        if (!lore?.live) return skipped(`${slot} does not exist`);
        if (lore.seed.home === "module" && this.module === "none") return skipped("the module is gone");
        if (lore.seed.home === "character" && this.trashed.character) return skipped("the character is in the trash");
        // The chat reads a frozen snapshot: an edit of the current card would not reach it.
        if (lore.seed.home === "character" && this.version?.at === "B")
            return skipped("version B is a frozen snapshot");
        return lore;
    }
    private async like(slot: LoreSlot, from: LoreSlot, id: string, text: string, marker: string): Promise<Step> {
        const model = this.lore.get(from);
        if (!model || this.lore.has(slot)) return skipped(`${slot} cannot be made like ${from}`);
        if (model.seed.home === "module" && this.module === "none") return skipped("the module is gone");
        if (model.seed.home === "character" && this.version?.at === "B")
            return skipped("version B is a frozen snapshot");
        const { activation, home } = model.seed;
        const seed: LoreSeed = { slot, id, comment: model.comment, home, activation, text, marker };
        const lore: Lore = { seed, text, comment: model.comment, live: true, off: false };
        const step = await this.writeBook(home, (all) => [...all, this.entry(lore)]);
        if (step.result === "applied") this.addLore(seed);
        return step;
    }
    private async switchLore(slot: LoreSlot, off: boolean): Promise<Step> {
        const lore = this.lore.get(slot);
        if (!lore?.live && off) return skipped(`${slot} does not exist`);
        if (!lore || lore.seed.home === "module")
            return skipped("only the character's own lore has a switch in the chat");
        if (lore.off === off) return skipped(`${slot} is already ${off ? "off" : "on"}`);
        const first = [...this.lore.values()].find((one) => one.live && one.seed.id === lore.seed.id);
        if (off && first !== lore) return skipped(`the switch reaches only the first entry with the id of ${slot}`);
        const chat = await this.chat();
        if (!chat) return skipped("the chat cannot be read");
        const kept = (chat.data.loreOverrides ?? []).filter((override: any) => override.entry.id !== lore.seed.id);
        const loreOverrides = off ? [...kept, { entry: this.entry(lore), off: true }] : kept;
        const step = await this.chatMeta({ set: { loreOverrides } });
        if (step.result === "applied") lore.off = off;
        return step;
    }

    /** Makes a keyword entry always active or gives it its keyword back, in its stored entry. */
    private async setActivation(slot: LoreSlot, to: "always" | "keyword"): Promise<Step> {
        const lore = this.editable(slot);
        if ("result" in lore) return lore;
        const { activation } = lore.seed;
        const always = to === "always";
        if ((activation === "always") === always) return skipped(`${slot} is already ${to}`);
        const keyword = activation === "always" ? lore.keyword : activation.keyword;
        if (keyword === undefined) return skipped(`${slot} never had a keyword`);
        const step = await this.writeLore(lore, (stored) => [
            { ...stored, key: always ? "" : keyword, alwaysActive: always },
        ]);
        if (step.result === "applied") {
            lore.keyword = keyword;
            lore.seed = { ...lore.seed, activation: always ? "always" : { keyword } };
            if (always && !lore.seed.fleeting) this.front.add(/Mk[0-9a-z]{4}x/.exec(lore.text)![0]);
        }
        return step;
    }

    // The chat

    private async chat(): Promise<{ revision: string; data: any } | undefined> {
        const read = await api("/api/resources/read", {
            method: "POST",
            body: JSON.stringify({ chats: [{ characterId: this.characterId, id: "k" }] }),
        });
        return read.body?.chats?.[0];
    }
    private async readRevision() {
        this.chatRevision = (await this.chat())?.revision ?? this.chatRevision;
    }
    private modules() {
        return [...(this.module === "on" ? [MODULE] : []), ...(this.uses("toolCall") ? [TOOLS] : [])];
    }
    private async chatOps(ops: Record<string, unknown>[]): Promise<Step> {
        await this.readRevision();
        const chats = [{ characterId: this.characterId, chatId: "k", baseRevision: this.chatRevision, ops }];
        return answered(await batch({ chats }));
    }
    private chatMeta(change: Record<string, unknown>): Promise<Step> {
        return this.chatOps([{ op: "meta", ...change }]);
    }
    private async trashChat(action: "trash" | "restore"): Promise<Step> {
        if (this.trashed.chat === (action === "trash")) return skipped(`the chat needs no ${action}`);
        if (action === "trash") {
            // The last chat of a character cannot go to the trash.
            const chat = { id: "other", name: "Other", fmIndex: -1, message: [], note: "", localLore: [] };
            const ops = [{ op: "create", chat }];
            await batch({ chats: [{ characterId: this.characterId, chatId: "other", baseRevision: null, ops }] });
        }
        await this.readRevision();
        const body = { characterId: this.characterId, chatId: "k", revision: this.chatRevision };
        const res = await api(`/api/chat-trash/${action}`, { method: "POST", body: JSON.stringify(body) });
        if (res.status === 200) {
            this.trashed.chat = action === "trash";
            this.chatRevision = res.body.revision;
        }
        return answered(res);
    }
    private characterRevision = "";
    private async trashCharacter(action: "trash" | "restore"): Promise<Step> {
        if (this.trashed.character === (action === "trash")) return skipped(`the character needs no ${action}`);
        if (action === "trash") this.characterRevision = (await this.character()).revision;
        const body = { characterId: this.characterId, revision: this.characterRevision };
        const res = await api(`/api/character-trash/${action}`, { method: "POST", body: JSON.stringify(body) });
        if (res.status === 200) {
            this.trashed.character = action === "trash";
            this.characterRevision = res.body.revision;
        }
        return answered(res);
    }

    // Memory

    private async memoryRoute(route: "edits" | "page-tools" | "revert", body: Record<string, unknown>) {
        const url = `/api/memory/structured/${this.characterId}/k`;
        const { revision } = (await api(url)).body ?? {};
        return api(`${url}/${route}`, { method: "POST", body: JSON.stringify({ revision, ...body }) });
    }
    private edit(edit: Record<string, unknown>) {
        return this.memoryRoute("edits", { edit });
    }
    private remember(page: PageSlot, { item, part, marker, label }: RecordSeed, id?: string) {
        this.memory.set(item, { page, part, label, live: true, ...(id ? { id } : {}) });
        if (part === "identity" || part === "note") this.front.add(marker);
    }
    private headingOf(part: RecordSeed["part"]) {
        return part === "note" ? NOTE_HEADING : part;
    }
    private async addRecord(slot: PageSlot, record: RecordSeed): Promise<Step> {
        const page = this.pages.get(slot);
        if (!page?.live) return skipped(`${slot} is not a live page`);
        if (this.memory.get(record.item)?.live) return skipped(`${record.item} exists`);
        const pageId = page.id;
        const { part, text, label = "" } = record;
        let res;
        if (part === "goal" || part === "condition") {
            const place = part === "goal" ? "goals" : "condition";
            res = await this.edit({ kind: "entryAdd", pageId, slot: place, label, text });
            if (res.status === 200) this.remember(slot, record, res.body.data.entries.at(-1).id);
        } else if (part === "relationship") {
            const other = record.to && this.pages.get(record.to);
            if (!other?.live) return skipped(`${record.to} is not a live page`);
            const target = { kind: "page", pageId: other.id };
            res = await this.edit({ kind: "relationshipAdd", pageId, target, standing: text });
            if (res.status === 200) this.remember(slot, record, res.body.data.relationships.at(-1).id);
        } else if (part === "fact") {
            const fact = { fact: text, visibility: "common", subjectPageId: pageId, holders: [] };
            res = await this.edit({ kind: "factAdd", ...fact });
            if (res.status === 200) this.remember(slot, record, res.body.data.id);
        } else {
            res = await this.edit({ kind: "sectionAdd", pageId, heading: this.headingOf(part), body: text });
            if (res.status === 200) this.remember(slot, record);
        }
        return answered(res);
    }
    private async changeRecord(item: ItemId, change: { text: string; marker: string } | null): Promise<Step> {
        const record = this.memory.get(item);
        const page = record && this.pages.get(record.page);
        if (!record?.live || !page?.live) return skipped(`${item} is not on a live page`);
        const { part, id } = record;
        const pageId = page.id;
        const text = change?.text;
        const edits = {
            goal: { kind: change ? "entryEdit" : "entryDelete", pageId, entryId: id, text },
            condition: { kind: change ? "entryEdit" : "entryDelete", pageId, entryId: id, text },
            relationship: {
                kind: change ? "relationshipEdit" : "relationshipDelete",
                pageId,
                relationshipId: id,
                standing: text,
            },
            fact: { kind: change ? "factEdit" : "factDelete", factId: id, fact: text },
        } as const;
        const section = {
            kind: change ? "section" : "sectionDelete",
            pageId,
            heading: this.headingOf(part),
            body: text,
        };
        const res = await this.edit(part in edits ? edits[part as keyof typeof edits] : section);
        if (res.status === 200) {
            if (!change) record.live = false;
            else if (part === "identity" || part === "note") this.front.add(change.marker);
        }
        return answered(res);
    }
    private async suppress(item: ItemId, suppressed: boolean): Promise<Step> {
        const record = this.memory.get(item);
        if (!record?.live || record.part !== "fact") return skipped(`${item} is not a fact`);
        return answered(await this.edit({ kind: "factSuppress", factId: record.id, suppressed }));
    }
    private storedPage(pageId: string): MemoryPage {
        const stored = harness.runnerStore.memory.readRecord(this.characterId, "k", "pages", pageId);
        if (!stored) throw new DeviceError(`page ${pageId} is not stored`);
        return stored.data as MemoryPage;
    }
    /** The writer's removal of a list entry, made with its own page function: the device runs no writer. */
    private writerDrop(item: ItemId): Step {
        const record = this.memory.get(item);
        const page = record && this.pages.get(record.page);
        if (!record?.live || !page?.live) return skipped(`${item} is not on a live page`);
        if (record.part !== "goal" && record.part !== "condition") return skipped(`${item} is no list entry`);
        const slot = record.part === "goal" ? "goals" : "condition";
        const target = { slot, label: record.label ?? "" } as MemoryPage["entries"] extends (infer E)[] | undefined
            ? E
            : never;
        const changes: PageChanges = new Map();
        let ids = 0;
        const stamp = {
            eventId: "drop",
            sources: [],
            at: Date.now(),
            newId: () => `${item}-drop-${Date.now()}-${++ids}`,
        };
        changeEntry(changes, this.storedPage(page.id), { target, text: null, kind: "delete" }, stamp);
        const pages = [...changes.values()].map((change) => change.page);
        if (pages.length === 0) throw new DeviceError(`the writer's removal of ${item} changed nothing`);
        writeMemory(harness.runnerStore, this.characterId, "k", { pages });
        record.live = false;
        return { result: "applied", detail: "seeded state" };
    }
    private async dropUndo(item: ItemId): Promise<Step> {
        const record = this.memory.get(item);
        const page = record && this.pages.get(record.page);
        if (!record || record.live || !page?.live) return skipped(`${item} was not dropped from a live page`);
        const drop = this.storedPage(page.id).history.findLast(({ id }) => id.startsWith(`${item}-drop-`));
        if (!drop) return skipped(`the writer did not drop ${item}`);
        const step = answered(await this.memoryRoute("revert", { pageId: page.id, historyId: drop.id }));
        if (step.result !== "applied") return step;
        record.live = true;
        record.id = this.storedPage(page.id).entries?.find(({ label }) => label === record.label)?.id;
        return step;
    }
    private async pageTool(slot: PageSlot, kind: "rename" | "trash" | "untrash", title?: string): Promise<Step> {
        const page = this.pages.get(slot);
        if (!page || page.live === (kind === "untrash")) return skipped(`${slot} cannot take ${kind}`);
        const tool = { kind, pageId: page.id, ...(title === undefined ? {} : { title }) };
        const res = await this.memoryRoute("page-tools", { tool });
        if (res.status === 200) page.live = kind !== "trash";
        return answered(res);
    }

    // Requests

    /** The provider's answers: a warm request always reads the cache, a scripted send follows its script. */
    private readonly respond = (record: harness.ProviderRecord): ProviderAnswer => {
        if (isAbandoned(record)) return { status: 500, json: { error: { message: "abandoned" } } };
        // Without a marker a provider keeps nothing, so the answer reports no cache use.
        const cached = JSON.stringify(record.body).includes('"cache_control"');
        const text = (content: string): ProviderAnswer =>
            record.body.stream
                ? { sse: this.claude ? claudeStream(content) : openaiStream(content) }
                : this.claude
                  ? claudeAnswer(content, cached ? undefined : { input_tokens: 5, output_tokens: 3 })
                  : { json: { choices: [{ message: { role: "assistant", content } }] } };
        if (isWarm(record)) {
            if (this.warmAnswer === "refused") return { status: 500, json: { error: { message: "no" } } };
            if (this.warmAnswer === "unproductive") return claudeAnswer("Warm.", { input_tokens: 5, output_tokens: 3 });
            return text("Warm.");
        }
        const REPLY = replyText(++this.replied);
        const first = this.answers++ === 0;
        if (first && this.takesMs > 0) vi.setSystemTime(Date.now() + this.takesMs);
        if (!first) return text(this.script === "unpunctuated" ? " ending at last." : REPLY);
        switch (this.script) {
            case "ok":
                return text(REPLY);
            case "uncached":
                if (!this.claude) return text(REPLY);
                return claudeAnswer(REPLY, { input_tokens: 5, output_tokens: 3 });
            case "cacheRead":
            case "cacheWrite": {
                if (!this.claude || !cached) return text(REPLY);
                const read = this.script === "cacheRead";
                return claudeAnswer(REPLY, {
                    input_tokens: 5,
                    output_tokens: 3,
                    cache_creation_input_tokens: read ? 0 : 128,
                    cache_read_input_tokens: read ? 64 : 0,
                });
            }
            case "unpunctuated":
                return text("The door creaked open without");
            case "rejected":
                return text("No.");
            case "http500":
                return { status: 500, json: { error: { message: "upstream broke" } } };
            case "toolCall": {
                const input = { notation: "1d6" };
                // The app keeps a tool result under its call id, so two calls of one chat may not share one.
                const id = `call_${this.replied}`;
                if (this.claude) {
                    const answer = claudeAnswer("").json as Record<string, unknown>;
                    const content = [{ type: "tool_use", id, name: "rollDice", input }];
                    return { json: { ...answer, stop_reason: "tool_use", content } };
                }
                const call = { name: "rollDice", arguments: JSON.stringify(input) };
                const tool_calls = [{ id, type: "function", function: call }];
                return { json: { choices: [{ message: { role: "assistant", content: "", tool_calls } }] } };
            }
        }
    };

    private async job(kind: string, extra: Record<string, unknown>) {
        await this.readRevision();
        const options = { realFallbackMs: this.jobLimitMs, chatRevision: this.chatRevision };
        const { status, body, terminal } = await job(kind, this.characterId, extra, options);
        if (status !== 200) return { step: answered({ status, body }) };
        const { jobId } = body as { jobId: string };
        if (!terminal) {
            abandonJobs(jobId);
            const asked = harness.requests.filter((record) => JSON.stringify(record.headers).includes(jobId)).length;
            throw new DeviceError(`a ${kind} job never ended`, { providerRequests: asked });
        }
        if (terminal.type === "error") return { step: refused(`${terminal.status} ${terminal.message}`), jobId };
        if (terminal.stopped) return { step: refused("the job ended without a send"), jobId };
        return { step: applied, terminal, jobId };
    }
    /** Runs one sending job, records its requests, and gives the last one the report stored with the reply. */
    private async send(
        collecting: Collecting,
        extra: Record<string, unknown>,
        script: ReplyScript = "ok",
        takesMs = 0,
    ) {
        this.script = script;
        this.answers = 0;
        this.takesMs = takesMs;
        const { step, terminal, jobId } = await this.job(collecting.kind, extra);
        this.takesMs = 0;
        const own = this.recorder.collect({ ...collecting, jobId });
        const last = own.at(-1);
        if (!terminal) return { step };
        if (!last) throw new DeviceError(`a ${collecting.kind} ended well without a request`, terminal);
        const messages: any[] = (await this.chat())?.data.message ?? [];
        const reply = messages.find(({ chatId }) => chatId === terminal.messageId) ?? messages.at(-1);
        const context = reply?.generationInfo?.context as ContextReport | undefined;
        if (context) Object.assign(last, reported(context));
        if (reply) this.reports.set(reply.chatId, last);
        return { step, last, replyId: reply?.chatId as string | undefined };
    }
    private async lastReply() {
        const last = (await this.chat())?.data.message.at(-1);
        return last?.role === "char" ? (last.chatId as string) : undefined;
    }
    private async reroll(collecting: Collecting) {
        const rerollMessageId = await this.lastReply();
        if (!rerollMessageId) return { step: skipped("the chat does not end with a reply") };
        const sent = await this.send(collecting, { rerollMessageId });
        if (sent.replyId) {
            for (const [index, id] of this.replies) if (id === rerollMessageId) this.replies.set(index, sent.replyId);
        }
        return sent;
    }
    private async preview(
        record: { action: number; kind: "preview" | "oocPreview"; anchor?: number },
        extra: Record<string, unknown>,
    ): Promise<Step> {
        const { step, terminal } = await this.job("preview", extra);
        this.recorder.collect({ action: record.action, kind: "unlabelled" });
        if (!terminal) return step;
        const result = terminal.result as GenerationPreviewResult;
        const context = result.context as ContextReport | undefined;
        this.recorder.assembled({ ...record, connection: this.connection }, result, context ? reported(context) : {});
        return step;
    }
    private async ooc({ anchor, via }: Extract<Action, { type: "ooc" }>, action: number): Promise<Step> {
        const anchorMessageId = this.replies.get(anchor);
        if (!anchorMessageId) return skipped(`action ${anchor} left no reply`);
        // Exchanges of one moment are ordered by their ids. Each segment has one anchor, as the panel makes them.
        const id = `q${String(action).padStart(4, "0")}`;
        const question = `${QUESTION} ${questionTag(action)}`;
        const exchange = { id, segment: `device-${anchor}`, anchorMessageId, question, time: Date.now() };
        const asked = await this.chatMeta({ merge: { oocLog: { [id]: exchange } } });
        if (asked.result !== "applied") return asked;
        if (via === "preview") return this.preview({ action, kind: "oocPreview", anchor }, { oocExchangeId: id });
        this.script = "ok";
        const body = {
            characterId: this.characterId,
            chatId: "k",
            oocExchangeId: id,
            clientId: "tab",
            mode: "model",
            context: {
                presetId,
                modelPresetId,
                personaId: harness.personaId,
                selectedPersonaId: harness.personaId,
                selectedCharacterId: this.characterId,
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
            },
        };
        const { status, text } = await asOoc(() =>
            whileStreaming(async () => {
                const res = await fetch(`${harness.base}/api/ooc/answer`, {
                    method: "POST",
                    headers: {
                        "risu-auth": await harness.signer.jwt(),
                        "x-resource-epoch": harness.epoch,
                        "content-type": "application/json",
                    },
                    body: JSON.stringify(body),
                });
                return { status: res.status, text: await res.text() };
            }),
        );
        const own = this.recorder.collect({ action, kind: "ooc", anchor });
        if (status !== 200) return refused(`HTTP ${status} ${text.slice(0, 200)}`);
        if (!own.length) throw new DeviceError("an OOC answer made no request", text.slice(0, 500));
        // The panel stores the answer it read, so a later question of the segment follows it.
        const answer = replyText(this.replied);
        return this.chatMeta({ merge: { oocLog: { [id]: { ...exchange, answer } } } });
    }
    /** Rewrites one message of an exchange. The person's message keeps its words, so it keeps its keywords. */
    private async editMessage({ send, part }: Extract<Action, { type: "messageEdit" }>, index: number): Promise<Step> {
        const [message, reply] = await this.exchange(send);
        if (!message || !reply) return skipped(`action ${send} left no exchange`);
        const tag = editedTag(send, index);
        const data =
            part === "reply"
                ? `Rewritten in step ${index + 1}.`
                : String(message.data).replace(/\(step [^)]*\)/, () => tag);
        const id = (part === "reply" ? reply : message).chatId;
        return this.chatOps([{ op: "setText", id, text: data }]);
    }
    private async deleteMessage(send: number): Promise<Step> {
        const [message, reply] = await this.exchange(send);
        if (!message || !reply) return skipped(`action ${send} left no exchange`);
        const step = await this.chatOps([{ op: "remove", ids: [message.chatId, reply.chatId] }]);
        if (step.result === "applied") this.replies.delete(send);
        return step;
    }
    /** The stored message of a send and its reply. */
    private async exchange(send: number): Promise<any[]> {
        const messages: any[] = (await this.chat())?.data.message ?? [];
        const at = messages.findIndex(({ chatId }) => chatId === this.replies.get(send));
        return at > 0 && messages[at - 1].role === "user" ? messages.slice(at - 1, at + 1) : [];
    }
    /** Reads the compaction preview and confirms it. */
    private async compact(when: "now" | "expiry"): Promise<Step> {
        const url = `${DYNAMIC_COMPACTION_PATH}/${this.characterId}/k`;
        const read = await api(url);
        if (read.status !== 200) return answered(read);
        const preview = read.body as DynamicCompactionPreview;
        // The figures are those of the last committed send, so they stand with its request.
        const described = this.recorder.records.findLast(
            ({ sent, kind, action }) =>
                sent &&
                !NO_ROUND.has(kind) &&
                this.outcomes.some((one) => one.index === action && one.result === "applied"),
        );
        if (described) described.preview = preview;
        if (!preview.held) return refused("none");
        const body = { characterId: this.characterId, chatId: "k", stamp: preview.stamp, when };
        return answered(await api(DYNAMIC_COMPACTION_PATH, { method: "POST", body: JSON.stringify(body) }));
    }
    private async seedEvent(action: Extract<Action, { type: "seedEvent" }>): Promise<Step> {
        const messageId = this.replies.get(action.sourceAction);
        const messages: any[] = (await this.chat())?.data.message ?? [];
        const index = messages.findIndex(({ chatId }) => chatId === messageId);
        if (!messageId || index < 0) return skipped(`action ${action.sourceAction} left no reply`);
        const event = memoryRecords([action.item], action.text).events[0];
        event.pinned = true;
        event.sources = [{ messageId, index, hash: messageSourceHash(messages[index]) }];
        writeMemory(harness.runnerStore, this.characterId, "k", { events: [event] });
        return { result: "applied", detail: "seeded state" };
    }
    private async restart(): Promise<Step> {
        await freshServer();
        return applied;
    }
    private async switchModule(to: "on" | "off" | "none"): Promise<Step> {
        if (this.module === "none" || this.module === to) return skipped(`the module is ${this.module}`);
        const before = this.module;
        if (to === "none") {
            const { revision, data } = await single("modules");
            const next = data.filter((m: any) => m.id !== MODULE);
            const step = answered(
                await batch({ ops: [{ kind: "modules", id: "main", baseRevision: revision, data: next }] }),
            );
            if (step.result === "applied") this.module = to;
            return step;
        }
        this.module = to;
        const step = await this.chatMeta({ set: { modules: this.modules() } });
        if (step.result !== "applied") this.module = before;
        return step;
    }

    private async perform(action: Action, index: number): Promise<Step> {
        if (this.superseded) throw new SupersededError();
        switch (action.type) {
            case "send": {
                const words = action.keywords.flatMap((slot) => {
                    const activation = this.lore.get(slot)?.seed.activation;
                    return activation && activation !== "always" ? [activation.keyword] : [];
                });
                const input = `${words.join(" ") || QUIET} ${messageTag(index)}`;
                const { step, last, replyId } = await this.send(
                    { action: index, kind: "send" },
                    { input },
                    action.reply,
                    action.takesMs,
                );
                if (replyId) this.replies.set(index, replyId);
                const whole = action.reply !== "unpunctuated" && action.reply !== "toolCall";
                this.variableSet = false;
                this.repeatable = whole ? (last ?? null) : null;
                return step;
            }
            case "reroll": {
                const { step, last } = await this.reroll({ action: index, kind: "reroll" });
                if (step.result !== "skipped") this.repeatable = this.variableSet ? null : (last ?? null);
                return step;
            }
            case "continue":
                if (!(await this.lastReply())) return skipped("the chat does not end with a reply");
                return (await this.send({ action: index, kind: "continue" }, {})).step;
            case "preview":
                return this.preview({ action: index, kind: "preview" }, {});
            case "ooc":
                return this.ooc(action, index);
            case "advance":
                this.warmAnswer = action.warm;
                await moveClock(action.ms);
                this.warmAnswer = undefined;
                return applied;
            case "messageEdit":
                return this.editMessage(action, index);
            case "messageDelete":
                return this.deleteMessage(action.send);
            case "loreEdit": {
                const lore = this.editable(action.slot);
                if ("result" in lore) return lore;
                const next = { ...lore, text: action.text, atDepth: action.at === "depth" };
                const step = await this.writeLore(lore, (stored) => [{ ...stored, content: this.content(next) }]);
                if (step.result === "applied") {
                    lore.text = action.text;
                    lore.atDepth = next.atDepth;
                    if (lore.seed.activation === "always" && !next.atDepth) this.front.add(action.marker);
                }
                return step;
            }
            case "loreRename": {
                const lore = this.editable(action.slot);
                if ("result" in lore) return lore;
                const step = await this.writeLore(lore, (stored) => [{ ...stored, comment: action.comment }]);
                if (step.result === "applied") lore.comment = action.comment;
                return step;
            }
            case "loreDelete": {
                const lore = this.editable(action.slot);
                if ("result" in lore) return lore;
                const step = await this.writeLore(lore, () => []);
                if (step.result === "applied") lore.live = false;
                return step;
            }
            case "loreRecreate":
                if (this.lore.get(action.like)?.live) return skipped(`${action.like} was not deleted`);
                return this.like(action.slot, action.like, action.id, action.text, action.marker);
            case "loreTwin": {
                const model = this.lore.get(action.like);
                if (!model?.live) return skipped(`${action.like} does not exist`);
                const id = action.sameId ? model.seed.id : `${model.seed.id}-${action.slot}`;
                return this.like(action.slot, action.like, id, action.text, action.marker);
            }
            case "loreOff":
            case "loreOn":
                return this.switchLore(action.slot, action.type === "loreOff");
            case "loreActivation":
                return this.setActivation(action.slot, action.to);
            case "moduleOff":
            case "moduleOn":
                return this.switchModule(action.type === "moduleOn" ? "on" : "off");
            case "moduleRemove":
                return this.switchModule("none");
            case "versionSwitch": {
                if (!this.version || this.version.at === action.to) return skipped("there is no such version to go to");
                const step = await this.chatMeta(
                    action.to === "B"
                        ? { set: { characterVersionId: this.version.id } }
                        : { unset: ["characterVersionId"] },
                );
                if (step.result === "applied") this.version.at = action.to;
                return step;
            }
            case "recordAdd":
                return this.addRecord(action.page, action.record);
            case "recordEdit":
                return this.changeRecord(action.item, action);
            case "recordDelete":
                return this.changeRecord(action.item, null);
            case "factHide":
            case "factShow":
                return this.suppress(action.item, action.type === "factHide");
            case "pageMode": {
                const page = this.pages.get(action.page);
                if (!page?.live) return skipped(`${action.page} is not a live page`);
                return answered(await this.edit({ kind: "page", pageId: page.id, contextMode: action.mode }));
            }
            case "pageRename":
                return this.pageTool(action.page, "rename", action.title);
            case "pageTrash":
                return this.pageTool(action.page, "trash");
            case "pageRestore":
                return this.pageTool(action.page, "untrash");
            case "memorySwitch":
                if (!this.hasMemory) return skipped("the chat has no memory");
                return this.chatMeta({ set: { memoryEnabled: action.on } });
            case "chatTrash":
            case "chatRestore":
                return this.trashChat(action.type === "chatTrash" ? "trash" : "restore");
            case "characterTrash":
            case "characterRestore":
                return this.trashCharacter(action.type === "characterTrash" ? "trash" : "restore");
            case "setVar":
                this.variableSet = true;
                return this.chatMeta({ merge: { scriptstate: { [`$${action.name}`]: action.value } } });
            case "connection":
                if (this.connection === action.to) return skipped(`the connection is already ${action.to}`);
                await selectConnection(action.to, this.sequence.world.auxiliaryStays);
                this.connection = action.to;
                return applied;
            case "warming":
                await patchProviders({ claudeRetrivalCaching: action.on });
                return applied;
            case "credential":
                return answered(await setKey(action.op === "replace" ? action.value : ""));
            case "compact":
                return this.compact(action.when);
            case "restart":
                return this.restart();
            case "seedEvent":
                return this.seedEvent(action);
            case "writerDrop":
                return this.writerDrop(action.item);
            case "dropUndo":
                return this.dropUndo(action.item);
        }
    }

    async play() {
        const quiet: readonly ActionType[] = ["send", "reroll", "preview", "ooc"];
        providerState.respond = this.respond;
        for (const [index, action] of this.sequence.actions.entries()) {
            const step = await this.perform(action, index);
            // What a repeated send would read may have changed, or the clock moved.
            if (step.result === "applied" && !quiet.includes(action.type)) this.repeatable = null;
            this.recorder.collect({ action: index, kind: "unlabelled" });
            this.outcomes.push({ index, ...step, at: Date.now() });
        }
    }

    /** Empties every server-side store of sections and placements, then asks for the last reply again. */
    private async makePair() {
        const accumulated = this.repeatable;
        if (!accumulated) return undefined;
        harness.runnerFeed.publish({ type: "epoch", epoch: harness.runnerStore.epoch() });
        const { step, last } = await this.reroll({ action: accumulated.action, kind: "reroll", fresh: true });
        if (!last) throw new DeviceError("the fresh request of the pair was not made", step);
        return { accumulated: accumulated.seq, fresh: last.seq };
    }
    /** Reads every report again whose reply is still in the chat: nothing may have changed it since (T-11). */
    private async readReportsAgain() {
        const messages: any[] = (await this.chat())?.data.message ?? [];
        for (const [id, record] of this.reports) {
            const context = messages.find(({ chatId }) => chatId === id)?.generationInfo?.context;
            const later = (context as ContextReport | undefined)?.dynamicSection;
            if (later) record.laterReport = later;
        }
    }
    async finish(freshPair: boolean) {
        await this.readReportsAgain();
        const pair = freshPair ? await this.makePair() : undefined;
        return {
            sequence: this.sequence,
            outcomes: this.outcomes,
            requests: this.recorder.records,
            ...(pair ? { freshPair: pair } : {}),
        };
    }
}

/** Ends everything a sequence can leave running, then moves the clock to the next one's start. */
async function endSequence() {
    await settleWarmRequests();
    await harness.server.context.memoryTasks?.drain();
    harness.server.context.llmRequests.pause("between device sequences");
    harness.server.context.llmRequests.resume();
    renewObserver();
    await vi.advanceTimersByTimeAsync(10 * MINUTE + (MINUTE - (Date.now() % MINUTE)));
}

/**
 * After a device error: gives up every job made so far and boots a new server, so that nothing the failed sequence
 * left running reaches the next one. A job's time to end is on the fake clock, which moves on meanwhile.
 */
async function recover() {
    abandonJobs();
    providerState.respond = () => ({ status: 500, json: { error: { message: "abandoned" } } });
    let state: "open" | "done" | "failed" = "open";
    let reason: unknown;
    const ended = freshServer().then(
        () => (state = "done"),
        (error) => {
            state = "failed";
            reason = error;
        },
    );
    const until = performance.now() + RECOVERY_WAIT;
    while (state === "open" && performance.now() < until) {
        await vi.advanceTimersByTimeAsync(MINUTE);
        await new Promise((resolve) => setImmediate(resolve));
    }
    if (state === "open") throw new DeviceError("the server of a failed sequence never ended");
    await ended;
    if (reason) throw reason;
    await endSequence();
}

let current: { run: Run; ended: Promise<unknown> } | null = null;
/** Set when a server could not be put right: no later sequence can be trusted. */
let broken: unknown;

/**
 * Runs one sequence. The fresh pair is left out when an applied action other than a preview or an OOC question
 * followed the last send: the request composed anew would then answer to another state than the one it is compared
 * with. Throws `DeviceError` when the device itself failed.
 */
export const runSequence: RunSequence = async (sequence, options = {}) => {
    while (current) {
        current.run.superseded = true;
        await current.ended;
    }
    if (broken) throw new DeviceError("an earlier sequence could not be ended", String(broken));
    const run = new Run(sequence, options);
    let release!: (value?: unknown) => void;
    current = { run, ended: new Promise((resolve) => (release = resolve)) };
    try {
        await run.seed();
        await run.play();
        const trace = await run.finish(options.freshPair ?? true);
        await endSequence();
        return trace;
    } catch (error) {
        await recover().catch((failure) => (broken = failure));
        throw error;
    } finally {
        current = null;
        release();
    }
};
