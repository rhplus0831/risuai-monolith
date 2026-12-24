// @vitest-environment node
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatOp } from "../../../shared/chats.ts";
import type { ContextReport } from "../../../shared/contextReport.ts";
import type { loreBook } from "../../../shared/database.ts";
import { DYNAMIC_COMPACTION_PATH, type DynamicSectionUsage } from "../../../shared/dynamicCompaction.ts";
import type { GenerationPreviewResult } from "../../../shared/jobs.ts";
import type { OpenAIChat } from "../../../shared/openai.ts";
import * as dynamicSection from "../prompt/dynamicSection.ts";
import { chatSourcesFingerprint, loreSourcesFingerprint } from "../prompt/dynamicSources.ts";
import { memoryRecords, writeMemory } from "./memoryFixtures.ts";
import {
    api,
    batch,
    bodies,
    cleanupOnce,
    deferred,
    job,
    patchPreset,
    patchProviders,
    presetId,
    profileId,
    providerState,
    runnerFeed,
    runnerStore,
    seedCharacter,
    server,
    single,
} from "./promptRunnerHarness.ts";

// The `dynamic` card's section through whole jobs: what the provider received, against the section the
// app's own store holds afterwards. The clock is the test's.

const created = vi.spyOn(dynamicSection, "createDynamicSectionStore");
let sections: dynamicSection.DynamicSectionStore;
const start = Date.UTC(2026, 0, 1);
const MINUTE = 60_000;
/** No limit compacts by itself; the assumed cache lifetime still does. */
const UNLIMITED = { patchCount: null, itemChanges: null, stalePercent: null, patchTokens: null };

beforeAll(async () => {
    sections = created.mock.results[0].value;
    created.mockRestore();
    await patchPreset("presets", presetId, {
        promptSettings: { trimStartNewChat: true, sendName: false, loreCacheMode: "split" },
        promptTemplate: [
            { type: "memory" },
            { type: "lorebook" },
            { type: "dynamic" },
            { type: "chat", rangeStart: 0, rangeEnd: "end" },
        ],
        regex: [],
    });
});

const setConnection = (fields: Record<string, unknown> = {}) =>
    patchPreset("modelProfiles", profileId, {
        customProxyRequestModel: "m",
        assumedCacheMinutes: 2,
        dynamicCompaction: UNLIMITED,
        ...fields,
    });

beforeEach(async () => {
    sections.clear();
    bodies.length = 0;
    vi.useFakeTimers({ now: start, toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    providerState.mode = { chunks: ["Reply."], delayMs: 0 };
    await setConnection();
    await patchProviders({
        useStreaming: false,
        halfStreaming: false,
        autoContinueChat: false,
        requestRetrys: 0,
        inlayErrorResponse: false,
    });
});

afterEach(() => {
    providerState.onRequest = null;
    vi.useRealTimers();
});

const lore = (content: string, key = ""): loreBook => ({
    id: content.toLowerCase(),
    comment: content,
    key,
    secondkey: "",
    mode: "normal",
    selective: false,
    alwaysActive: !key,
    content,
    insertorder: 100,
});
const LORE = [lore("Harbor"), lore("Cloud", "rain"), lore("Hail", "hail"), lore("Frost", "ice")];

const seed = (chat: Record<string, unknown> = {}, globalLore = LORE, tokenBudget = 500) =>
    seedCharacter({
        name: "Ada",
        messages: [{ role: "user", chatId: "u", data: "first" }],
        chat,
        extra: { globalLore, loreSettings: { scanDepth: 1, tokenBudget }, alternateGreetings: ["Hello again."] },
    });

const current = (characterId: string) => runnerStore.readRefs([], { chats: [{ characterId, id: "k" }] }).chats[0].data!;
function change(characterId: string, op: ChatOp) {
    runnerStore.applyChanges({
        chats: [{ characterId, chatId: "k", baseRevision: runnerStore.chatRevision(characterId, "k")!, ops: [op] }],
    });
}

/** Writes the character's lorebook alone, as deleting an entry while another chat is open does. */
async function writeLore(id: string, globalLore: loreBook[]) {
    const { revision, data } = (await api(`/api/resources/characters/${id}`)).body;
    const res = await batch({
        ops: [{ kind: "characters", id, baseRevision: revision, data: { ...data, globalLore } }],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
}

const bare = (messages: readonly OpenAIChat[]) => messages.map(({ role, content }) => ({ role, content }));
const texts = (messages: readonly OpenAIChat[]) => messages.map(({ content }) => content);
/** A section with lore alone: its base, then its numbered updates. */
const base = (...names: string[]) =>
    [
        "<Active Lorebook Entries>",
        names.map((name, i) => `[Lore${i ? ` (${i + 1})` : ""}]\n${name}`).join("\n\n"),
        "</Active Lorebook Entries>",
    ].join("\n");
const update = (ordinal: number, text: string) => dynamicUpdate(ordinal, `Updated: ${text}`);
const dynamicUpdate = (ordinal: number, body: string) =>
    `${ordinal === 1 ? `${dynamicSection.DYNAMIC_UPDATE_GUIDANCE}\n\n` : ""}<Update ${ordinal}>\n${body}\n</Update ${ordinal}>`;

/** Sends, rerolls or fails, and returns what the provider received with the report the reply stored. */
async function send(chaId: string, input: string, rerollMessageId?: string) {
    const { terminal } = rerollMessageId
        ? await job("reroll", chaId, { rerollMessageId })
        : await job("send", chaId, { input });
    expect(terminal, JSON.stringify(terminal)).toMatchObject({ type: "done", messageId: expect.any(String) });
    const reply = current(chaId).message.at(-1)!;
    const context = reply.generationInfo?.context as ContextReport;
    return { id: reply.chatId!, messages: bare(bodies.at(-1).messages), context, section: context.dynamicSection };
}
/** The section right after the lorebook card, up to the first entry that is none of it. */
function sectionIn(messages: readonly OpenAIChat[]): string[] {
    const rest = texts(messages).slice(1);
    return rest.slice(
        0,
        rest.findIndex((text) => !/^<Active Lorebook|<Update \d+>/.test(text)),
    );
}

async function commits<T>(run: () => Promise<T>): Promise<{ result: T; committed: boolean }> {
    const commit = vi.spyOn(sections, "commit");
    try {
        const result = await run();
        return { result, committed: commit.mock.calls.length > 0 };
    } finally {
        commit.mockRestore();
    }
}

describe("the dynamic section across jobs", () => {
    it("continues the last successful send, and starts over once the connection's cache lifetime passed", async () => {
        const id = await seed();
        await send(id, "rain");
        vi.setSystemTime(start + MINUTE);
        providerState.onRequest = async () => {
            vi.setSystemTime(start + 1.5 * MINUTE);
        };
        const second = await send(id, "hail");
        providerState.onRequest = null;
        expect(sectionIn(second.messages)).toEqual([base("Cloud"), update(1, "[Lore (2)]\nHail")]);
        expect(second.section).toMatchObject({ action: "append", patches: 1 });

        // The lifetime counts from a request's start, not from its reply half a minute later.
        vi.setSystemTime(start + 3 * MINUTE - 1);
        providerState.onRequest = async () => {
            vi.setSystemTime(start + 3.5 * MINUTE);
        };
        const third = await send(id, "ice");
        providerState.onRequest = null;
        expect(sectionIn(third.messages)).toEqual([...sectionIn(second.messages), update(2, "[Lore (3)]\nFrost")]);
        vi.setSystemTime(start + 5 * MINUTE - 1);
        const expired = await send(id, "hail");
        expect(expired.section).toMatchObject({
            action: "rebuild",
            reason: "expired",
            patches: 0,
            before: { patches: 2 },
        });
        expect(sectionIn(expired.messages)).toEqual([base("Hail")]);
        const next = await send(id, "rain");
        expect(sectionIn(next.messages)).toEqual([base("Hail"), update(1, "[Lore (2)]\nCloud")]);
        expect(next.section).toMatchObject({ patches: 1, itemChanges: 0, staleTokens: 0 });
        // Compaction rewrote nothing it was made from.
        expect(
            current(id)
                .message.filter(({ role }) => role === "user")
                .map(({ data }) => data),
        ).toEqual(["first", "rain", "hail", "ice", "hail", "rain"]);
        const { body } = await api(`/api/resources/characters/${id}`);
        expect(body.data.globalLore).toEqual(LORE);
    });

    it.each([
        { off: "the option", connection: { dynamicCompaction: { ...UNLIMITED, onCacheExpiry: false } } },
        { off: "the assumed lifetime", connection: { assumedCacheMinutes: 0 } },
    ])("never compacts for the time with $off off", async ({ connection }) => {
        await setConnection(connection);
        const id = await seed();
        await send(id, "rain");
        await send(id, "hail");
        vi.setSystemTime(start + 7 * 24 * 60 * MINUTE);
        expect((await send(id, "ice")).section).toMatchObject({ action: "append", patches: 2 });
    });

    it("follows the connection's limits, and the chat's memory preset where the connection sets none", async () => {
        await setConnection({ dynamicCompaction: { ...UNLIMITED, patchCount: 2 } });
        const id = await seed();
        await send(id, "rain");
        await send(id, "hail");
        expect((await send(id, "ice")).section).toMatchObject({ action: "rebuild", reason: "patchCount", patches: 0 });

        await setConnection({ dynamicCompaction: undefined });
        const presets = await single("hypaV3Presets");
        const { items, selectedId } = presets.data;
        const patchMemoryPreset = async (structured: unknown) => {
            const { revision } = await single("hypaV3Presets");
            const res = await api("/api/resources/batch", {
                method: "POST",
                body: JSON.stringify({
                    ops: [
                        {
                            kind: "hypaV3Presets",
                            id: "main",
                            baseRevision: revision,
                            data: {
                                ...presets.data,
                                items: items.map((item: any) =>
                                    item.id === selectedId
                                        ? { ...item, settings: { ...item.settings, structured } }
                                        : item,
                                ),
                            },
                        },
                    ],
                }),
            });
            expect(res.status, JSON.stringify(res.body)).toBe(200);
        };
        const selected = items.find((item: any) => item.id === selectedId).settings.structured;
        await patchMemoryPreset({ ...selected, dynamicCompaction: { ...UNLIMITED, patchCount: 1 } });
        try {
            const withMemory = await seed({ memoryEnabled: true, memoryMode: "structuredMemory" });
            await send(withMemory, "rain");
            expect((await send(withMemory, "hail")).section).toMatchObject({ reason: "patchCount", patches: 0 });
            const without = await seed();
            await send(without, "rain");
            expect((await send(without, "hail")).section).toMatchObject({ action: "append", patches: 1 });
        } finally {
            await patchMemoryPreset(selected);
        }
    });

    it("shows the next send's section in both previews and OOC, and commits none of them", async () => {
        const id = await seed({
            memoryEnabled: true,
            memoryMode: "structuredMemory",
            oocLog: { q: { id: "q", segment: "discussion", anchorMessageId: "u", question: "hail?", time: 1000 } },
        });
        const page = memoryRecords(["map"], "Harbor map").pages[0];
        page.contextMode = "always";
        writeMemory(runnerStore, id, "k", { pages: [page] });
        await send(id, "rain");
        sections.requestCompaction(id, "k");
        change(id, {
            op: "append",
            anchor: { end: true },
            messages: [{ role: "user", chatId: "u9", data: "hail" }],
        } as unknown as ChatOp);
        const { committed } = await commits(async () => {
            for (const kind of ["preview", "previewPrompt", "preview", "ooc"] as const) {
                const { terminal } =
                    kind === "ooc" ? await job("preview", id, { oocExchangeId: "q" }) : await job(kind, id);
                if (terminal?.type !== "done") throw new Error(JSON.stringify(terminal));
                const messages =
                    kind === "previewPrompt"
                        ? JSON.parse(terminal.result as string).body.messages
                        : (terminal.result as GenerationPreviewResult).messages;
                expect(texts(messages), kind).toContain(base("Hail"));
                if (kind === "preview") {
                    expect((terminal.result as GenerationPreviewResult).context?.dynamicSection).toMatchObject({
                        action: "rebuild",
                        reason: "compact",
                    });
                }
            }
        });
        expect(committed).toBe(false);
        expect(bodies).toHaveLength(1);
        // The request to compact still waits for a send, and one send settles it.
        const sent = await send(id, "hail");
        expect(sent.section).toMatchObject({ action: "rebuild", reason: "compact", patches: 0 });
        expect((await send(id, "rain")).section).toMatchObject({ action: "append", patches: 1 });
    });

    it("adds no second update after a failed, stopped or aborted reply", async () => {
        const id = await seed();
        await send(id, "rain");
        const expected = [base("Cloud"), update(1, "[Lore (2)]\nHail")];
        const { committed } = await commits(async () => {
            providerState.mode = { status: 500, chunks: [], delayMs: 0 };
            expect((await job("send", id, { input: "hail" })).terminal).toMatchObject({ type: "error" });
            expect(sectionIn(bodies.at(-1).messages)).toEqual(expected);
            await patchProviders({ inlayErrorResponse: true });
            expect((await job("send", id, { input: "hail" })).terminal).toMatchObject({ type: "done", stopped: true });
            await patchProviders({ inlayErrorResponse: false });
            const arrived = deferred<void>();
            const release = deferred<void>();
            const resume = cleanupOnce(() => release.resolve());
            const accepted = deferred<string>();
            providerState.mode = { chunks: ["Late reply."], delayMs: 0 };
            providerState.onRequest = async () => {
                arrived.resolve();
                await release.promise;
            };
            const onEvent = (event: any) => event.type === "accepted" && accepted.resolve(event.jobId);
            const pending = job("send", id, { input: "hail" }, { onEvent });
            try {
                const [jobId] = await Promise.all([accepted.promise, arrived.promise]);
                expect(server.context.generationJobs.abort(jobId, "tab")).toBe(true);
            } finally {
                resume();
            }
            expect((await pending).terminal).toMatchObject({ type: "error", reason: "aborted" });
            providerState.onRequest = null;
            providerState.mode = { chunks: ["Reply."], delayMs: 0 };
        });
        expect(committed).toBe(false);
        const { result, committed: sent } = await commits(() => send(id, "hail"));
        expect(sent).toBe(true);
        expect(sectionIn(result.messages)).toEqual(expected);
        expect(result.section).toMatchObject({ action: "append", patches: 1 });

        // Another answer to the same message sends the same section, and adds nothing to it.
        const reroll = await send(id, "", result.id);
        expect(reroll.messages).toEqual(result.messages);
        expect(reroll.section).toMatchObject({ action: "reuse", patches: 1 });
    });

    it("keeps chats, branches, greetings and models apart", async () => {
        const a = await seed();
        await send(a, "rain");
        await send(a, "hail");
        const b = await seed();
        const other = await send(b, "ice");
        expect(sectionIn(other.messages)).toEqual([base("Frost")]);
        expect(sectionIn((await send(a, "ice")).messages)).toHaveLength(3);

        // A branch holds the same messages under another id: it continues no section of the chat it left.
        const branch = await seed({ message: current(a).message });
        const branched = await send(branch, "hail");
        expect(branched.section).toMatchObject({ action: "compose", reason: "initial" });
        expect(sectionIn(branched.messages)).toEqual([base("Hail")]);

        change(a, { op: "meta", set: { fmIndex: 0 } });
        const greeted = await send(a, "hail");
        expect(greeted.section).toMatchObject({ action: "compose", reason: "initial" });
        change(a, { op: "meta", set: { fmIndex: -1 } });
        await setConnection({ customProxyRequestModel: "alternative" });
        expect((await send(a, "hail")).section).toMatchObject({ action: "compose", reason: "initial" });
        await setConnection();
        expect((await send(a, "hail")).section).toMatchObject({ action: "reuse", patches: 2 });
    });

    it("forgets a replaced chat, and all of them once a backup is restored", async () => {
        const [a, b] = [await seed(), await seed()];
        for (const id of [a, b]) {
            await send(id, "rain");
            await send(id, "hail");
        }
        change(a, { op: "replace", chat: { ...current(a), message: [] } });
        expect(sectionIn((await send(a, "ice")).messages)).toEqual([base("Frost")]);
        expect(sectionIn((await send(b, "ice")).messages)).toHaveLength(3);
        runnerFeed.publish({ type: "epoch", epoch: runnerStore.epoch() });
        expect(sections.size()).toBe(0);
        const restored = await send(b, "rain");
        expect(restored.section).toMatchObject({ action: "compose", reason: "initial" });
        expect(sectionIn(restored.messages)).toEqual([base("Cloud")]);
    });

    it("continues no section from before a reply that was sent without one", async () => {
        const id = await seed();
        await send(id, "rain");
        await send(id, "hail");
        const settings = (await single("presets")).data.find((preset: any) => preset.id === presetId).promptSettings;
        await patchPreset("presets", presetId, { promptSettings: { ...settings, loreCacheMode: "off" } });
        try {
            const without = await send(id, "rain");
            expect(sectionIn(without.messages)).toEqual([]);
            expect(sections.size()).toBe(0);
        } finally {
            await patchPreset("presets", presetId, { promptSettings: settings });
        }
        expect((await send(id, "hail")).section).toMatchObject({ action: "compose", reason: "initial" });
    });

    it("commits nothing when the chat was replaced while its reply was on the way", async () => {
        const id = await seed();
        await send(id, "rain");
        providerState.onRequest = async () => {
            change(id, { op: "replace", chat: { ...current(id) } });
        };
        const { committed } = await commits(() => job("send", id, { input: "hail" }));
        providerState.onRequest = null;
        expect(bodies).toHaveLength(2);
        expect(committed).toBe(false);
        expect((await send(id, "ice")).section).toMatchObject({ action: "compose", reason: "initial" });
    });
});

describe("lore a person took away", () => {
    const [HARBOR, CLOUD] = LORE;
    /** What the chat's switch for an entry of the character stores: a link by id. */
    const link = (id: string): loreBook => ({ ...lore(""), id, mode: "child" });

    it.each([
        ["the linked entry's own text", lore("Gate", "tide"), "Gate"],
        [
            "text the linked entry injects",
            { ...lore("Gate", "tide"), content: "@@inject_lore Cloud\nGate" },
            "Cloud Gate",
        ],
    ])("leaves with a deleted entry whose link the chat still has: %s", async (_, linked, shown) => {
        const id = await seed({ localLore: [link("gate")] }, [HARBOR, linked, CLOUD]);
        const first = await send(id, "rain");
        expect(sectionIn(first.messages).join()).toContain(shown);
        const same = await send(id, "rain");
        expect(sectionIn(same.messages)).toEqual(sectionIn(first.messages));
        expect(same.section).toMatchObject({ action: "reuse", patches: 0 });

        await writeLore(id, [HARBOR, CLOUD]);
        const deleted = await send(id, "rain");
        expect(texts(deleted.messages).join()).not.toContain("Gate");
        expect(sectionIn(deleted.messages)).toEqual([base("Cloud")]);
        expect(deleted.section).toMatchObject({ action: "rebuild", reason: "revoked", patches: 0 });
        // The link that names nothing now asks for no further rebuild.
        const after = await send(id, "rain");
        expect(sectionIn(after.messages)).toEqual(sectionIn(deleted.messages));
        expect(after.section).toMatchObject({ action: "reuse", patches: 0 });
    });

    // An exported lorebook keeps the ids of its entries, so a copy imported into the chat has the original's.
    const SOURCE = { ...lore("@@inject_lore Cloud\nGale", "rain"), id: "source" };
    it.each([
        ["an entry", CLOUD, { ...CLOUD, content: "Fog" }, ["Cloud"], ["Fog"]],
        ["an entry's injected text", SOURCE, { ...SOURCE, content: "Mist" }, ["Cloud Gale"], ["Mist", "Cloud"]],
    ])("leaves although the chat's own lore has a copy with the id: %s", async (_, original, copy, before, after) => {
        const id = await seed({}, [HARBOR, CLOUD, ...(original === CLOUD ? [] : [original])]);
        const first = await send(id, "rain");
        expect(sectionIn(first.messages)).toEqual([base(...before)]);
        change(id, { op: "meta", set: { localLore: [copy], loreOverrides: [{ entry: original, off: true }] } });
        const replaced = await send(id, "rain");
        expect(sectionIn(replaced.messages)).toEqual([base(...after)]);
        expect(replaced.section).toMatchObject({ action: "rebuild", reason: "revoked", patches: 0 });
        expect((await send(id, "rain")).section).toMatchObject({ action: "reuse", patches: 0 });
    });

    it("leaves when the chat's link passes from a deleted entry to the chat's own copy of it", async () => {
        const gate = lore("Gate", "tide");
        const id = await seed({ localLore: [{ ...gate, content: "Fort" }, link("gate")] }, [HARBOR, gate]);
        expect(sectionIn((await send(id, "rain")).messages)).toEqual([base("Gate")]);
        await writeLore(id, [HARBOR]);
        const deleted = await send(id, "rain");
        expect(sectionIn(deleted.messages)).toEqual([base("Fort")]);
        expect(deleted.section).toMatchObject({ action: "rebuild", reason: "revoked", patches: 0 });
    });

    it("costs no new base where nothing left: a copy with an entry's id joins the chat's own lore", async () => {
        const id = await seed();
        const first = await send(id, "rain");
        change(id, { op: "meta", set: { localLore: [{ ...CLOUD, content: "Fog" }] } });
        const joined = await send(id, "rain");
        expect(sectionIn(joined.messages).slice(0, 1)).toEqual(sectionIn(first.messages));
        expect(sectionIn(joined.messages).at(-1)).toContain("<Update 1>\nUpdated: [Lore (2)]\nFog\n</Update 1>");
        expect(joined.section).toMatchObject({ action: "append", patches: 1 });
    });
});

describe("lore a macro puts into another entry", () => {
    const [HARBOR, , HAIL] = LORE;
    const named = (id: string, content: string, key = ""): loreBook => ({ ...lore(content, key), id, comment: id });
    const CLOUD = named("cloud", "Cloud {{position::sky}}", "rain");
    const SKY = named("sky", "@@position pt_sky\nGale", "wind");
    const NESTED = { ...SKY, content: "@@position pt_sky\n{{position::deep}}" };
    const DUST = { ...SKY, content: "@@position pt_sky\nDust" };
    /** Has no key, so nothing activates it and only a macro shows it. */
    const NOTE: loreBook = { ...named("note", "Gale"), alwaysActive: false };
    const FOLDER: loreBook = { ...named("folder", "", "folder-key"), mode: "folder" };
    const LIST = named("list", "Cloud {{lorebook}}", "rain");
    /** Shows the lorebook's third entry alone. */
    const THIRD = named("third", "Cloud {{dictelement::{{arrayelement::{{lorebook}}::2}}::content}}", "rain");

    const erase =
        (...left: loreBook[]) =>
        (id: string) =>
            writeLore(id, left);
    const turnOff = (entry: loreBook) => async (id: string) =>
        change(id, { op: "meta", set: { loreOverrides: [{ entry, off: true }] } });
    const emptyChatLore = async (id: string) => change(id, { op: "meta", set: { localLore: [] } });

    type Row = {
        how: string;
        book: loreBook[];
        withdraw: (id: string) => Promise<void>;
        /** The chat's own lore. */
        localLore?: loreBook[];
        /** What the sends after the first one say, where a keyword stops before the entry goes. */
        later?: string;
    };
    const rows: Row[] = [
        { how: "a position, deleted", book: [HARBOR, CLOUD, SKY], withdraw: erase(HARBOR, CLOUD) },
        { how: "a position, switched off in the chat", book: [HARBOR, CLOUD, SKY], withdraw: turnOff(SKY) },
        {
            how: "a position inside another, deleted",
            book: [HARBOR, CLOUD, NESTED, named("deep", "@@position pt_deep\nGale", "wind")],
            withdraw: erase(HARBOR, CLOUD, NESTED),
        },
        {
            how: "a position whose entry it edited, deleted",
            book: [HARBOR, CLOUD, DUST, named("gust", "@@inject_lore sky\nGale", "wind")],
            withdraw: erase(HARBOR, CLOUD, DUST),
        },
        {
            how: "a position, deleted after its own keyword stopped",
            book: [HARBOR, CLOUD, SKY],
            later: "rain",
            withdraw: erase(HARBOR, CLOUD),
        },
        {
            how: "a position, deleted after the other entry's keyword stopped",
            book: [HARBOR, CLOUD, SKY, HAIL],
            later: "hail",
            withdraw: erase(HARBOR, CLOUD, HAIL),
        },
        { how: "the lorebook, deleted", book: [HARBOR, LIST, NOTE], withdraw: erase(HARBOR, LIST) },
        { how: "the lorebook, switched off in the chat", book: [HARBOR, THIRD, NOTE], withdraw: turnOff(NOTE) },
        {
            how: "the lorebook, in a folder switched off in the chat",
            book: [HARBOR, LIST, FOLDER, { ...NOTE, folder: FOLDER.key }],
            withdraw: turnOff(FOLDER),
        },
        {
            how: "the lorebook, deleted from the chat's own lore",
            book: [HARBOR, THIRD],
            localLore: [NOTE],
            withdraw: emptyChatLore,
        },
        {
            how: "the lorebook, deleted after the other entry's keyword stopped",
            book: [HARBOR, THIRD, NOTE, HAIL],
            later: "hail",
            withdraw: erase(HARBOR, THIRD, HAIL),
        },
    ];
    /** Sends, sends again with nothing taken away, takes the entry away, and sends twice more. */
    async function expectGone(id: string, { withdraw, later = "rain wind" }: Row) {
        const first = await send(id, "rain wind");
        expect(sectionIn(first.messages).join()).toContain("Gale");
        // A keyword that stops takes nothing back, and without a change the section repeats as it was.
        const kept = await send(id, later);
        const same = later === "rain wind";
        expect(sectionIn(kept.messages).slice(0, same ? undefined : 1)).toEqual(sectionIn(first.messages));
        expect(kept.section).toMatchObject({ action: same ? "reuse" : "append", patches: same ? 0 : 1 });

        await withdraw(id);
        const gone = await send(id, later);
        expect(texts(gone.messages).join()).not.toContain("Gale");
        expect(gone.section).toMatchObject({ action: "rebuild", reason: "revoked", patches: 0 });
        const next = await send(id, later);
        expect(sectionIn(next.messages)).toEqual(sectionIn(gone.messages));
        expect(next.section).toMatchObject({ action: "reuse", patches: 0 });
    }

    it.each(rows)("leaves with its own entry: put in by $how", async (row) => {
        await expectGone(await seed({ localLore: row.localLore ?? [] }, row.book), row);
    });

    // An entry the section keeps while it is off is rendered on every send, so it can take text later.
    it.each([
        ["a position", [HARBOR, CLOUD, SKY], [HARBOR, CLOUD]],
        ["the lorebook", [HARBOR, THIRD, NOTE], [HARBOR, THIRD]],
    ])("leaves with its own entry: put in by %s while the other entry was off", async (_, book, left) => {
        const id = await seed({}, left);
        expect(sectionIn((await send(id, "rain")).messages).join()).not.toContain("Gale");
        await writeLore(id, book);
        const taken = await send(id, "wind");
        expect(sectionIn(taken.messages).at(-1)).toContain("Updated: [Lore]\nCloud Gale");
        await writeLore(id, left);
        const gone = await send(id, "wind");
        expect(texts(gone.messages).join()).not.toContain("Gale");
        // Nothing is active, so no new base takes its place.
        expect(sectionIn(gone.messages)).toEqual([]);
    });

    it("leaves with its own entry where the lorebook card is a snapshot", async () => {
        const settings = (await single("presets")).data.find((preset: any) => preset.id === presetId).promptSettings;
        await patchPreset("presets", presetId, { promptSettings: { ...settings, loreCacheMode: "snapshot" } });
        try {
            const id = await seed({}, [HARBOR, CLOUD, SKY]);
            // The first card takes the entries active then, so the others go to the section.
            await send(id, "quiet");
            await expectGone(id, rows[0]);
        } finally {
            await patchPreset("presets", presetId, { promptSettings: settings });
        }
    });

    it("costs no new base for an entry that joins the lorebook a text shows", async () => {
        const id = await seed({}, [HARBOR, THIRD, NOTE]);
        const first = await send(id, "rain");
        await writeLore(id, [HARBOR, THIRD, NOTE, HAIL]);
        const joined = await send(id, "rain");
        expect(sectionIn(joined.messages)).toEqual(sectionIn(first.messages));
        expect(joined.section).toMatchObject({ action: "reuse", patches: 0 });
        // Only what the text could show counts: the entry that came later leaves without a new base.
        await writeLore(id, [HARBOR, THIRD, NOTE]);
        expect((await send(id, "rain")).section).toMatchObject({ action: "reuse", patches: 0 });
    });

    it("counts against the lore budget, once while its entry is active", async () => {
        const storm = { ...SKY, content: `@@position pt_sky\n${Array(30).fill("storm").join(" ")}` };
        const storms = (messages: readonly OpenAIChat[]) =>
            texts(messages)
                .join(" ")
                .match(/\bstorm\b/g)?.length ?? 0;
        const limit = 48;
        const id = await seed({}, [CLOUD, storm], limit);
        for (const input of ["rain wind", "rain", "rain wind", "rain"]) {
            const { messages } = await send(id, input);
            expect(storms(messages), input).toBeLessThanOrEqual(limit);
        }

        // The other entry's keyword stops: the words stay in the section once, and there is room for them.
        const other = await seed({}, [CLOUD, storm], limit);
        const first = await send(other, "rain wind");
        const off = await send(other, "wind");
        expect(sectionIn(off.messages)).toEqual(sectionIn(first.messages));
        expect(off.section).toMatchObject({ action: "reuse", patches: 0 });
    });
});

describe("a person's compaction of the dynamic section between sends", () => {
    const usage = ({ patches, itemChanges, baseTokens, patchTokens, staleTokens }: DynamicSectionUsage) => ({
        patches,
        itemChanges,
        baseTokens,
        patchTokens,
        staleTokens,
    });
    const status = (id: string) => sections.inspect(id, "k");
    const preview = (id: string) => api(`${DYNAMIC_COMPACTION_PATH}/${id}/k`);
    /** Sends rain, hail and ice, so the section holds a base and two updates, and returns the last send. */
    async function threeSends(id: string) {
        await send(id, "rain");
        await send(id, "hail");
        const last = await send(id, "ice");
        expect(sectionIn(last.messages)).toEqual([
            base("Cloud"),
            update(1, "[Lore (2)]\nHail"),
            update(2, "[Lore (3)]\nFrost"),
        ]);
        return last;
    }

    it("changes nothing by a preview the person does not confirm", async () => {
        const id = await seed();
        await send(id, "rain");
        await send(id, "hail");
        const before = status(id);
        expect(before).toMatchObject({ scheduled: false, candidate: { sent: { patches: 1 } } });
        for (let i = 0; i < 2; i++) {
            const read = await preview(id);
            expect(read.status, JSON.stringify(read.body)).toBe(200);
            expect(read.body).toMatchObject({
                held: true,
                busy: false,
                stamp: `${before!.stamp}:${chatSourcesFingerprint(runnerStore, id, "k")}`,
                estimate: { sent: { patches: 1 }, compacted: { patches: 0 }, cacheTtlMs: 2 * MINUTE },
                scheduled: false,
            });
            expect(read.body.manual).toBeUndefined();
        }
        expect(status(id)).toEqual(before);
        const next = await send(id, "ice");
        expect(next.section).toMatchObject({ action: "append", patches: 2 });
        expect(next.section?.requested).toBeUndefined();
        expect(sectionIn(next.messages)).toHaveLength(3);
    });

    it("sends the compacted base once, compared with the section the last send transmitted", async () => {
        const id = await seed();
        const last = await threeSends(id);
        const stamp = status(id)!.stamp;
        expect(sections.compactNow(id, "k", stamp)).toMatchObject({ outcome: "compacted" });
        expect(status(id)).toMatchObject({
            manual: { before: usage(last.section!), after: { patches: 0 } },
            scheduled: false,
        });

        const compacted = await send(id, "ice");
        expect(compacted.section).toMatchObject({
            action: "rebuild",
            reason: "compact",
            requested: "now",
            patches: 0,
            before: usage(last.section!),
        });
        expect(compacted.section!.before!.patches).toBeGreaterThan(0);
        expect(sectionIn(compacted.messages)).toEqual([base("Frost")]);
        expect(texts(compacted.messages).some((text) => /<Update \d+>/.test(text))).toBe(false);
        // The reply that was sent before keeps the report it was stored with.
        const stored = current(id).message.find(({ chatId }) => chatId === last.id)!;
        expect((stored.generationInfo?.context as ContextReport).dynamicSection).toEqual(last.section);
        expect(status(id)!.manual).toBeUndefined();

        const next = await send(id, "rain");
        expect(next.section).toMatchObject({ action: "append", patches: 1 });
        expect(sectionIn(next.messages)).toEqual([base("Frost"), update(1, "[Lore (2)]\nCloud")]);
    });

    it("keeps a compaction through a failed send, carries it out once, and refuses the same stamp twice", async () => {
        const id = await seed();
        const last = await threeSends(id);
        const stamp = status(id)!.stamp;
        expect(sections.compactNow(id, "k", stamp)).toMatchObject({ outcome: "compacted" });
        const waiting = status(id);
        expect(sections.compactNow(id, "k", stamp)).toEqual({ outcome: "stale" });
        expect(status(id)).toEqual(waiting);

        providerState.mode = { status: 500, chunks: [], delayMs: 0 };
        expect((await job("send", id, { input: "ice" })).terminal).toMatchObject({ type: "error" });
        providerState.mode = { chunks: ["Reply."], delayMs: 0 };
        expect(sectionIn(bodies.at(-1).messages)).toEqual([base("Frost")]);
        expect(status(id)).toEqual(waiting);

        const compacted = await send(id, "ice");
        expect(compacted.section).toMatchObject({
            action: "rebuild",
            reason: "compact",
            requested: "now",
            before: usage(last.section!),
        });
        expect(sectionIn(compacted.messages)).toEqual([base("Frost")]);
        const next = await send(id, "rain");
        expect(next.section).toMatchObject({ action: "append", patches: 1 });
        expect(next.section?.reason).toBeUndefined();
        expect(sections.compactNow(id, "k", stamp)).toEqual({ outcome: "stale" });
    });

    it("compacts at the first send after the assumed cache lifetime, and once", async () => {
        const id = await seed();
        await send(id, "rain");
        await send(id, "hail");
        expect(sections.scheduleCompaction(id, "k", status(id)!.stamp)).toMatchObject({ outcome: "scheduled" });
        expect(status(id)!.scheduled).toBe(true);

        vi.setSystemTime(start + MINUTE);
        const early = await send(id, "ice");
        expect(early.section).toMatchObject({ action: "append", patches: 2 });
        expect(status(id)!.scheduled).toBe(true);

        // The lifetime counts from the last send's request, a minute after the schedule.
        vi.setSystemTime(start + 3 * MINUTE - 1);
        expect((await send(id, "ice")).section).toMatchObject({ action: "reuse", patches: 2 });
        vi.setSystemTime(start + 5 * MINUTE);
        const expired = await send(id, "ice");
        expect(expired.section).toMatchObject({
            action: "rebuild",
            reason: "compact",
            requested: "expiry",
            patches: 0,
            before: { patches: 2 },
        });
        expect(expired.section?.reached).toBeUndefined();
        expect(sectionIn(expired.messages)).toEqual([base("Frost")]);
        expect(status(id)!.scheduled).toBe(false);

        await send(id, "rain");
        vi.setSystemTime(start + 8 * MINUTE);
        const later = await send(id, "hail");
        // The connection's own expiry compacts again; the schedule does not.
        expect(later.section).toMatchObject({ action: "rebuild", reason: "expired" });
        expect(later.section?.requested).toBeUndefined();
    });

    it("drops a schedule that an automatic compaction carried out before the lifetime passed", async () => {
        await setConnection({ dynamicCompaction: { ...UNLIMITED, patchCount: 2, onCacheExpiry: false } });
        const id = await seed();
        await send(id, "rain");
        await send(id, "hail");
        expect(sections.scheduleCompaction(id, "k", status(id)!.stamp)).toMatchObject({ outcome: "scheduled" });

        vi.setSystemTime(start + MINUTE);
        const limited = await send(id, "ice");
        expect(limited.section).toMatchObject({ action: "rebuild", reason: "patchCount", patches: 0 });
        expect(limited.section?.requested).toBeUndefined();
        expect(status(id)!.scheduled).toBe(false);

        vi.setSystemTime(start + 4 * MINUTE);
        const after = await send(id, "rain");
        expect(after.section).toMatchObject({ action: "append", patches: 1 });
        expect(after.section?.reason).toBeUndefined();
    });

    it("refuses to cancel a schedule that a send after the lifetime already took, and compacts once", async () => {
        const id = await seed();
        await send(id, "rain");
        await send(id, "hail");
        expect(sections.scheduleCompaction(id, "k", status(id)!.stamp)).toMatchObject({ outcome: "scheduled" });
        vi.setSystemTime(start + 5 * MINUTE);

        const arrived = deferred<void>();
        const release = deferred<void>();
        const resume = cleanupOnce(() => release.resolve());
        providerState.onRequest = async () => {
            arrived.resolve();
            await release.promise;
        };
        const pending = job("send", id, { input: "ice" });
        try {
            await arrived.promise;
            const cancel = await api(`${DYNAMIC_COMPACTION_PATH}/${id}/k/schedule`, { method: "DELETE" });
            expect(cancel.status).toBe(409);
            expect(cancel.body).toMatchObject({ reason: "busy" });
            expect(status(id)!.scheduled).toBe(true);
        } finally {
            providerState.onRequest = null;
            resume();
        }
        expect((await pending).terminal).toMatchObject({ type: "done" });
        const reply = current(id).message.at(-1)!;
        expect((reply.generationInfo?.context as ContextReport).dynamicSection).toMatchObject({
            action: "rebuild",
            reason: "compact",
            requested: "expiry",
        });
        expect(status(id)!.scheduled).toBe(false);
        const next = await send(id, "rain");
        expect(next.section).toMatchObject({ action: "append", patches: 1 });
    });

    it("records the lore a send started from, and marks the candidate once the character's lore changed", async () => {
        const id = await seed();
        await send(id, "rain");
        await send(id, "hail");
        expect(status(id)!.candidate?.sources).toBe(loreSourcesFingerprint(runnerStore, id));
        const fresh = await preview(id);
        expect(fresh.body.estimate.sourcesChanged).toBeUndefined();

        const read = await api("/api/resources/read", {
            method: "POST",
            body: JSON.stringify({ refs: [{ kind: "characters", id }] }),
        });
        const [stored] = read.body.items;
        const edited = await api("/api/resources/batch", {
            method: "POST",
            body: JSON.stringify({
                ops: [
                    {
                        kind: "characters",
                        id,
                        baseRevision: stored.revision,
                        data: { ...stored.data, globalLore: [...LORE, lore("Gate", "tide")] },
                    },
                ],
            }),
        });
        expect(edited.status, JSON.stringify(edited.body)).toBe(200);
        const changed = await preview(id);
        expect(changed.body.estimate).toMatchObject({ sourcesChanged: true });
        const now = await api(DYNAMIC_COMPACTION_PATH, {
            method: "POST",
            body: JSON.stringify({ characterId: id, chatId: "k", stamp: changed.body.stamp, when: "now" }),
        });
        expect(now.status).toBe(409);
        expect(now.body).toMatchObject({ reason: "sourcesChanged" });
        expect(status(id)!.manual).toBeUndefined();

        // The next send starts from the lore as it is, and its candidate says so.
        await send(id, "ice");
        expect((await preview(id)).body.estimate.sourcesChanged).toBeUndefined();
    });

    it("does not compact for a schedule the person cancelled", async () => {
        await setConnection({ dynamicCompaction: { ...UNLIMITED, onCacheExpiry: false } });
        const id = await seed();
        await send(id, "rain");
        await send(id, "hail");
        const scheduled = sections.scheduleCompaction(id, "k", status(id)!.stamp);
        expect(scheduled).toMatchObject({ outcome: "scheduled", status: { scheduled: true } });
        expect(sections.cancelSchedule(id, "k")).toMatchObject({
            outcome: "unscheduled",
            status: { scheduled: false },
        });
        expect(status(id)!.scheduled).toBe(false);

        vi.setSystemTime(start + 3 * MINUTE);
        const after = await send(id, "ice");
        expect(after.section).toMatchObject({ action: "append", patches: 2 });
        expect(after.section?.reason).toBeUndefined();
    });
});
